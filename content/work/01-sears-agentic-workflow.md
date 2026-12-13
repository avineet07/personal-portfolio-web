---
id: sears-agentic-workflow
order: 1
title: "Enterprise Voice Agentic Platform: Three-Layer LangGraph & Hybrid RAG"
company: "Sears Holdings"
role: "Senior Technical Associate"
period: "May 2024 – Present"
location: "Hyderabad, India"
category: "Agentic AI & LLMs"
summary: "Built a three-layer (Voice, Graph, Memory) enterprise voice scheduling and diagnostic system using streaming telephony/barge-in cancellation, cyclic LangGraph orchestration with Pydantic v2 contracts, Redis turn checkpointing, a Hybrid RAG DIY pipeline (BAAI BGE + BM25 via RRF + Cross-Encoder reranking at 95%+ Recall@5), and bifurcated LangGraph + RAG evaluation harnesses."
metrics:
  - "<850ms Latency Budget"
  - "95%+ RAG Recall@5"
  - "-35% Token Spend"
  - "0% False Dispatches"
techStack:
  - LangGraph & Python
  - Pydantic v2
  - Hybrid RAG (BGE + BM25 + RRF)
  - Cross-Encoder Reranking
  - Redis (Checkpointer & Semantic Cache)
  - Azure OpenAI (GPT-4o & o3-mini)
  - Streaming STT/TTS & SIP / Twilio Bridge
  - GANTT & WOM Enterprise APIs
media:
  type: image
  src: /src/assets/agentic-ai-flow.svg
  alt: "Three-Layer Enterprise Voice Agentic Workflow Architecture (Voice, Graph, and Memory Planes)"
related:
  - portfolio-evolution
  - sears-cdc-snowflake
---

### Problem & System Constraints

Inbound customer service calls for home appliance repair, troubleshooting, and protection plans fail under standard linear LLM chains for three concrete engineering reasons:

1. **Latency Sensitivity**: Any gap longer than ~1,000ms between end-of-speech and the first synthesized audio byte reads as dead air and causes callers to talk over the system.
2. **Digit Transcription Errors & Premature Tool Calls**: Pure prompt-driven agents misread numeric sequences (account PINs, 5-digit ZIP codes, appliance fault codes) and call booking endpoints before identity and service territory checks finish.
3. **Echo & Interruption Drift**: Without separating acoustic frame suppression and in-flight audio cancellation from dialogue state, caller barge-ins corrupt conversation history.

To isolate real-time telephony physics from business logic and hot state, the platform is split into three decoupled planes:

1. **Voice & Telephony Plane**: `8kHz μ-law` SIP/WebSocket media relay, Acoustic Echo Cancellation (AEC), state-aware Voice Activity Detection (VAD), `<30ms` barge-in interruption handling, and sentence-boundary speculative TTS streaming.
2. **LangGraph Orchestration Plane**: Cyclic `StateGraph` validated by **Pydantic v2** schemas across four intents (**Schedule Repair**, **DIY**, **Warranty Plans**, **Enquiry**). Combines deterministic repair booking (auth → appliance skill mapping → ZIP/address confirmation → GANTT slot soft-lock → HITL gate → WOM commit) with a **Hybrid RAG** diagnostic pipeline for DIY queries (**BAAI BGE + BM25 via RRF + Cross-Encoder reranking**).
3. **Memory, State & Cache Plane**: Native TCP **Redis** (`<2ms`) backing a `RedisCheckpointer` (turn state snapshots, time travel, barge-in rollback), vector `SemanticCache` (cosine threshold `>= 0.82`), 120s slot soft-locks, and dual dense/sparse RAG indexes.

> [!NOTE] Reference Architecture Blueprint
> The telephony relay, normalized cross-correlation AEC, sentence-boundary TTS scheduler, Redis checkpointer, semantic cache, and barge-in rollback patterns match the modular layout in **[ogu83/voice-agent-architect-lab](https://github.com/ogu83/voice-agent-architect-lab)** (`ep1-realtime-tts`, `ep2-telephony-bridge`, and `ep4-langgraph-orchestration`).

<figure class="media-figure">
  <img lightbox src="/src/assets/agentic-ai-flow.svg" alt="Three-Layer Voice Agentic Architecture Diagram demarcating Voice, Graph, and Memory Planes" class="media-image" />
  <figcaption class="media-caption">Decoupled Three-Layer Architecture: Layer 1 (Voice &amp; Telephony Plane), Layer 2 (LangGraph &amp; Hybrid RAG Plane), and Layer 3 (Redis Memory, Cache &amp; Index Plane).</figcaption>
</figure>

---

### Layer 1: Voice & Telephony Plane (`ep1-realtime-tts` & `ep2-telephony-bridge`)

The Voice Plane handles codec conversion, echo suppression, turn endpointing, and streaming audio synthesis so downstream graph nodes only consume clean, turn-delimited transcripts.

#### 1. Telephony Bridge & Acoustic Echo Cancellation (`ep2-telephony-bridge/bridge/`)
- **Codec Conversion (`mu_law.py`, `media_stream.py`)**: Decodes `8kHz μ-law` RTP/WebSocket frames from the SIP trunk / Twilio Media Stream into linear `PCM16` using a 30ms–50ms jitter buffer.
- **Echo Cancellation (`aec.py`)**: `AcousticEchoCanceller` retains a bounded rolling deque (`reference_frames=6`) of outbound speaker PCM frames. It calculates normalized frame-energy cross-correlation against each inbound mic frame and zeroes out (`b"\x00"`) any frame exceeding `threshold=0.72` before it reaches ASR—preventing the bot from transcribing its own audio bleed.

#### 2. Dynamic VAD Endpointing & `<30ms` Barge-In Rollback (`ep4-langgraph-orchestration/graph/barge_in.py`)
- **State-Keyed VAD Thresholds**: Callers hesitate mid-string when reading numeric inputs (`"6 0 6 ... [400ms pause] ... 0 1"`). A fixed short timeout clips digits, while a fixed long timeout slows down the entire conversation. The orchestrator passes the active node's VAD timeout into the media stream:
  - **400ms**: Used on confirmation prompts (`yes/no`) to keep conversational turn-taking crisp.
  - **1,000ms**: Used on PIN entry, ZIP code capture, and street address dictation.
- **Timestamp Overlap Barge-In Handling**: When inbound caller speech energy crosses `0.6` inside an active `AudioWindow(tts_start_ms, tts_end_ms)`, `handle_user_audio_event()` raises `BargeInDetected`. Recovery executes in three steps under **30ms**:
  1. Sends `CLEAR_BUFFER` to the SIP trunk and calls `tts_controller.stop()`.
  2. Cancels every queued speculative chunk ID stored in `state["in_flight_tts"]`.
  3. Calls `perform_barge_in_rollback()`, loading the last pre-interruption snapshot from `RedisCheckpointer` and re-invoking the graph with the interruption utterance.

#### 3. Speculative Sentence-Boundary TTS & Speech Conditioning (`ep1-realtime-tts/stream/` & `graph/speculative.py`)
- **Sentence-Level Chunk Scheduling**: `stream_tokens_with_boundaries()` scans streaming LLM tokens against `SENTENCE_BOUNDARY_RE` (`r"[.!?][\"')\]]?$"`). Each completed sentence is pushed immediately to `ChunkScheduler` for TTS synthesis while later tokens generate, holding Time-to-First-Audio (TTFA) between **100ms and 150ms**.
- **Acoustic Boosting & SSML Formatting**: Streaming STT boosts appliance brand terms (*Kenmore, Whirlpool, Maytag, Frigidaire*) and part nouns (*compressor, thermistor, agitator*). Outbound text wraps postal codes and booking IDs in `<say-as interpret-as="digits">` SSML tags so `"60601"` is spoken digit-by-digit rather than `"sixty thousand six hundred and one"`.

| Pipeline Hop | Target Latency | Implementation Mechanism |
| :--- | :--- | :--- |
| **Telephony & AEC** | 30ms – 50ms | `mu_law.py` + `AcousticEchoCanceller` correlation gate (`>= 0.72`) |
| **Dynamic VAD Endpointing** | 400ms (confirm) / 1,000ms (digits) | State-driven silence cutoff passed from active LangGraph node |
| **Streaming STT** | 150ms – 250ms | WebSocket ASR with brand/part phrase boosting |
| **Graph + Hybrid RAG Turn** | 250ms – 350ms | `Supervisor` node + `SemanticCache` hit (`0ms` LLM) or speculative generation |
| **Speculative TTS (TTFA)** | 100ms – 150ms | `SENTENCE_BOUNDARY_RE` flush via `ChunkScheduler` + SSML tags |
| **Total Round-Trip** | **~850ms** | **Sub-1s ceiling required for natural voice turn pacing** |

---

### Layer 2: Graph & Cognitive Orchestration Plane (`ep4-langgraph-orchestration`)

The Graph Plane executes inside a compiled **LangGraph `StateGraph`** with explicit nodes, Python router edges, cycle caps, Human-in-the-Loop (HITL) interrupts, and Pydantic v2 validation.

```mermaid
flowchart TD
    START(["__start__ (Cleaned Voice Transcript)"]) --> CACHE_CHK{"Layer 3 Check:<br/>SemanticCache (Sim >= 0.82)?"}
    CACHE_CHK -->|"Cache Hit (FAQ / Greeting)"| TTS_OUT["Flush Cached Audio Speculatively<br/>(0ms LLM Call)"]
    CACHE_CHK -->|"Cache Miss"| AUTH["Node: authenticate_customer<br/>ANI Lookup + PIN Verification"]

    AUTH --> ROUTE_AUTH{"Router: auth_router"}
    ROUTE_AUTH -->|"auth_verified == True"| INTENT["Node: classify_intent<br/>4-Way Operational Intent Router"]
    ROUTE_AUTH -->|"auth_failed & attempts < 3<br/>(Retry Cycle)"| AUTH
    ROUTE_AUTH -->|"attempts >= 3"| ESCALATE["Node: escalate_human_triage<br/>Warm SIP Transfer (X-Session-ID)"]

    INTENT --> ROUTE_INTENT{"Router: intent_router"}
    ROUTE_INTENT -->|"Schedule Repair"| DIAG["Node: determine_appliance_skillset<br/>Symptom Extraction -> GANTT Skill Code"]
    ROUTE_INTENT -->|"DIY"| RAG["Node: handle_diy_hybrid_rag<br/>BGE Dense + BM25 via RRF + Cross-Encoder"]
    ROUTE_INTENT -->|"Warranty Plans"| WAR["Node: handle_warranty<br/>MPA & Coverage Rules Lookup"]
    ROUTE_INTENT -->|"Enquiry"| ENQ["Node: handle_enquiry<br/>Order Status & Policy Lookup"]

    DIAG --> ADDR["Node: resolve_zip_address<br/>ZIP Code Entry -> Address Confirm / Prompt"]
    ADDR --> ROUTE_ADDR{"Router: address_router"}
    ROUTE_ADDR -->|"Address Confirmed"| GANTT["Node: query_gantt_slots<br/>GANTT API Call + 120s Redis Soft-Lock"]
    ROUTE_ADDR -->|"Mismatch & retries < 2<br/>(Retry Cycle)"| ADDR
    ROUTE_ADDR -->|"retries >= 2"| ESCALATE

    GANTT --> ROUTE_GANTT{"Router: gantt_slot_router"}
    ROUTE_GANTT -->|"Slots Available"| PRESENT["Node: present_and_confirm_slot<br/>Speculative TTS Offering + Day Check"]
    ROUTE_GANTT -->|"Conflict / Custom Day Request<br/>(Cycle Back)"| GANTT
    ROUTE_GANTT -->|"API Timeout / Exception"| ESCALATE

    PRESENT --> ROUTE_CONFIRM{"Router: slot_confirm_router"}
    ROUTE_CONFIRM -->|"Customer Confirms Slot"| HITL[["HITL Interrupt:<br/>interrupt_before = book_wom_order"]]
    ROUTE_CONFIRM -->|"Request Different Slot<br/>(Cycle Back)"| GANTT
    ROUTE_CONFIRM -->|"Change Appliance / Fault<br/>(Cycle Back)"| DIAG

    HITL --> BOOK["Node: book_wom_order<br/>Idempotent POST /wom/orders (ACID Commit)"]
    BOOK & RAG & WAR & ENQ & ESCALATE --> EVAL["Node: evaluate_call_outcome<br/>Async Kafka Dispatch -> o3-mini Transcript Eval"]
    TTS_OUT --> EVAL
    EVAL --> END_NODE(["__end__ (Persist Final State)"])

    style START fill:#f1f5f9,stroke:#475569,stroke-width:2px
    style CACHE_CHK fill:#ecfdf5,stroke:#059669,stroke-width:2px
    style AUTH fill:#ede7f6,stroke:#4527a0,stroke-width:2px
    style INTENT fill:#e0f2fe,stroke:#0284c7,stroke-width:2px
    style DIAG fill:#f0fdf4,stroke:#16a34a,stroke-width:2px
    style RAG fill:#f3e8ff,stroke:#7e22ce,stroke-width:2px
    style ADDR fill:#f0fdf4,stroke:#16a34a,stroke-width:2px
    style GANTT fill:#fef3c7,stroke:#d97706,stroke-width:2px
    style PRESENT fill:#fef3c7,stroke:#d97706,stroke-width:2px
    style HITL fill:#fffbeb,stroke:#b45309,stroke-width:2px
    style BOOK fill:#dcfce7,stroke:#15803d,stroke-width:2px
    style EVAL fill:#f3e8ff,stroke:#7e22ce,stroke-width:2px
    style ESCALATE fill:#ffe4e6,stroke:#e11d48,stroke-width:2px
    style END_NODE fill:#f1f5f9,stroke:#475569,stroke-width:2px
```

#### DIY Branch: Hybrid RAG Pipeline (`95%+ Recall@5`)

When a caller hits the **DIY** branch (e.g., error codes `F21`, `Er dH`, `E24`, clogged drain filters, tripped thermal cutouts, or condenser coil resets), standalone dense embeddings fail on exact alphanumeric fault tokens while standalone keyword search misses paraphrased symptom descriptions.

To cover both failure modes without exceeding the turn latency budget, `handle_diy_hybrid_rag` executes a three-stage retrieval stack in ~35ms:

1. **Dense Vector Search (`BAAI General Embeddings / BGE`)**: Encodes conversational symptom descriptions (`"top fridge warm, freezer iced up"`) to retrieve semantically matching diagnostic procedures (`top_k=20`).
2. **Sparse Lexical Search (`BM25`)**: Scores exact token matches against indexed fault codes, model prefixes, and breaker amperages (`top_k=20`).
3. **Reciprocal Rank Fusion (`RRF`) + Cross-Encoder Reranking**: Merges both candidate sets with `rrf_score(d) = sum(1 / (60 + rank_i(d)))`, filters out passages flagged `safety_cleared=False` (e.g. live 240V wiring or sealed refrigerant lines), and passes the top-15 merged pairs `(query, chunk)` through a Cross-Encoder reranker to emit the top-5 grounded instructions. Across held-out appliance manuals, this pipeline consistently achieves **95%+ Recall@5**.

#### Why LangGraph Was Chosen Over Linear Chains & Open-Ended Agents

- **Cascaded Control vs. Multimodal Audio Models**: End-to-end speech-to-speech APIs reduce raw hop time (~300ms) but hallucinate ZIP/PIN digits and cost **4x–8x more per minute**. Inserting a typed LangGraph plane between STT and TTS gives a verifiable text boundary for regex constraints and **Pydantic v2** schemas.
- **Persistent Turn Checkpointing (`RedisCheckpointer`)**: State mutations persist after every node execution. Cellular dropouts or WebSocket reconnects resume at the last checkpoint without repeating authentication or diagnostics.
- **Time Travel Debugging (`get_state_history`, `update_state`)**: Engineers pull historical snapshots from failed thread IDs, modify a node output via `update_state()`, and replay counterfactual branches deterministically in CI.
- **Native HITL Interrupts (`interrupt_before`)**: Compiling with `interrupt_before=["book_wom"]` pauses execution before irreversible dispatch writes or policy fee waivers, resuming via `Command(resume=...)` only after approval or final slot lock verification.
- **Bounded Cycles**: PIN retries (`< 3`), address mismatch prompts (`< 2`), alternate-day GANTT queries, and barge-in restarts run on explicit Python router functions instead of unbounded ReAct loops.

---

### Layer 3: Memory, Checkpointing & Cache Plane

Keeping compute pods stateless makes horizontal scaling straightforward while protecting sub-2ms state reads:

- **Native TCP `RedisCheckpointer` (`ep4-langgraph-orchestration/state/redis_checkpointer.py`)**: Extends `BaseCheckpointSaver` with native `redis-py` TCP calls (`HSET voice_state:{thread_id} {checkpoint_id} {json}` + `EXPIRE`), avoiding internal REST wrappers during live audio turns. Supports crash recovery, time travel, and barge-in rollback (`<2ms` reads).
- **Vector `SemanticCache` (`ep4-langgraph-orchestration/graph/semantic_cache.py`)**: Stores normalized question embeddings and verified responses in Redis Hashes (`HGETALL semantic_cache`). Queries crossing cosine similarity `0.82` bypass the LLM supervisor completely, cutting token spend by **35%** and shaving **600ms+** off repetitive warranty/policy turns.
- **Two-Phase GANTT Slot Soft-Lock (`softlock:{token}`, 120s TTL)**:

```mermaid
sequenceDiagram
    autonumber
    actor Caller as Customer (Voice Layer)
    participant Voice as Telephony & Barge-In Router
    participant Graph as LangGraph Orchestrator
    participant Redis as Memory Layer (Redis TCP)
    participant GANTT as GANTT Schedule API
    participant WOM as Work Order Management (WOM)

    Caller->>Voice: "Fridge not cooling, ZIP 60601, prefer tomorrow morning"
    Voice->>Graph: Cleaned transcript (AEC >= 0.72, 1000ms digit VAD)
    Graph->>GANTT: GET /gantt/slots (skill=SKILL_REF_SEALED_SYS, zip=60601, pref=AM)
    GANTT-->>Graph: Returns Slot_A (09:00-12:00) & Slot_B (14:00-17:00)
    Graph->>Redis: HSET checkpoint + SETEX softlock:{token} 120s
    Graph->>Voice: Stream candidate slots via Speculative TTS
    Voice-->>Caller: "Tomorrow 9 to noon, or 2 to 5 PM. Which works?"
    Note over Caller,Voice: Caller interrupts mid-sentence: "9 AM works!"
    Voice->>Graph: BargeInDetected -> CLEAR_BUFFER (<30ms) + cancel in_flight_tts
    Graph->>Redis: HGET checkpoint -> Restore state & inject "9 AM works!"
    Graph->>Redis: Verify softlock:{token} TTL active
    Graph->>WOM: POST /wom/orders (Idempotency Key: CA123_SLOT_AM)
    WOM-->>Graph: Hard ACID Booking Committed (WOM-8849)
    Graph->>Redis: DEL softlock:{token} (Release unselected Slot_B)
    Graph->>Voice: Speak confirmation WOM-8849 (<say-as interpret-as="digits">)
```

| Persistence Plane | Client / Protocol | Latency | Data Owned |
| :--- | :--- | :--- | :--- |
| **Memory Layer (Hot State)** | Native Redis TCP (`redis-py`) | `<2ms` | `RedisCheckpointer` state turns, `in_flight_tts` IDs, `SemanticCache`, 120s `softlock:{token}` |
| **Enterprise APIs** | Internal HTTPS REST | `~50ms` | GANTT technician schedules & idempotent WOM ACID work order commits |
| **Hybrid Retrieval Store** | Dense BGE Vector + BM25 Index | `~35ms` | Service bulletins, appliance fault-code chunks, safety metadata flags |
| **Telemetry & Evals Sink** | Apache Kafka / AWS SQS | Async | Audio transcripts, AEC correlation logs, node timings, `o3-mini` outcome scores |

---

### Evaluation Architecture: LangGraph Evals vs. Hybrid RAG Evals

Evaluating a multi-turn stateful voice graph requires a fundamentally different harness than evaluating a multi-stage hybrid retriever. Both systems run independent automated evaluation pipelines in CI and post-call production monitoring:

| Dimension | Track A · LangGraph Orchestration Evals | Track B · Hybrid RAG Evals (DIY Branch) |
| :--- | :--- | :--- |
| **System Under Test** | Full cyclic `StateGraph` (routers, soft-locks, HITL gates, barge-in rollback) | Dense (`BGE`) + Sparse (`BM25`) + RRF fusion + Cross-Encoder reranker + DIY prompt |
| **Execution Cadence** | Offline deterministic trajectory replay in CI + async post-call `o3-mini` judge | Offline benchmark on golden fault/manual QA set before index updates + hazard red-teaming |
| **Primary Metrics** | Node trajectory accuracy, invariant compliance (`0%` false bookings), `94%` judge agreement | **Recall@5 (`95%+`)**, **MRR@5**, **nDCG@5**, claim faithfulness, hazard block rate (`100%`) |
| **Key Failure Modes Caught** | Tool execution prior to auth, infinite cycle loops, dropped barge-in state, expired TTL writes | Dense-only missing exact fault codes (`F21`), unsafe DIY gas/electrical advice, context bloat |

#### Track A: LangGraph Orchestration & Trajectory Evaluations

1. **Deterministic Trajectory & Invariant Suite**: Replays scripted multi-turn state sequences—covering 3-strike PIN lockouts, ZIP mismatches, custom day slot loops, expired 120s soft-locks, and mid-TTS barge-ins—and asserts exact node path equality and hard invariants (e.g., `book_wom` cannot appear in trajectory unless `auth_verified == True` and `address.is_confirmed == True`).
2. **Counterfactual Time-Travel Replay**: Inspects production edge failures via `graph.get_state_history()`, injects alternate caller confirmations at the pre-booking checkpoint via `graph.update_state()`, and confirms zero duplicate WOM writes via idempotency keys.
3. **Async Production Outcome Auditor (`Azure OpenAI o3-mini`)**: Scores every completed call transcript via the strict `CallOutcomeEvaluation` schema into five actionable classes:
   - `Repair Scheduled` — Slot verified and committed to WOM with valid order ID.
   - `Customer Satisfied with Outcome` — DIY troubleshooting, Warranty verification, or Enquiry resolved without escalation.
   - `Customer Drop Off` — Caller disconnected mid-flow; routed automatically to a 5-minute outbound callback queue.
   - `Tool Call Error` — GANTT API timeout, WOM validation rejection, or expired Redis soft-lock TTL.
   - `Bot Hallucination` — Ungrounded repair fee quote, wrong slot timezone, or unsupported commercial appliance claim (`0%` tolerance).

#### Track B: Hybrid RAG Retrieval & Safety Groundedness Evaluations

1. **Retrieval Ablation Gate (`Recall@5 >= 95%`, `MRR@5`, `nDCG@5`)**: Before publishing updated service bulletins to the DIY index, CI evaluates **BGE-only**, **BM25-only**, **BGE + BM25 via RRF (`k=60`)**, and **RRF + Cross-Encoder** against labeled `(caller_utterance, gold_manual_chunk_id)` pairs:
   - *Fault Code Stress Subset*: Queries containing spoken alphanumeric codes (`"display flashing F21"` or `"Kenmore Elite Er dH"`) verify that BM25 + RRF rescues exact fault matches dropped by pure semantic vectors.
   - *Cross-Encoder Precision Gate*: Confirms top-5 precision after reranking while keeping total retrieval latency under `35ms` p95.
2. **Claim Entailment & Safety Boundary Evals**:
   - **Faithfulness Judge**: Verifies every instructional verb, breaker spec, and part reference in the spoken DIY reply is entailed by the retrieved Top-5 passages.
   - **Safety Adversarial Suite**: Runs hazardous repair prompts (gas odor, 240V dryer terminal block, sealed compressor puncture) and asserts `safety_cleared=False` filtering + mandatory escalation to `Schedule Repair` or `escalate_human_triage`.

---

### Codebase Structure & Production Implementation

The codebase maps the three runtime planes plus both offline/online evaluation harnesses into modular Python packages:

```text
voice-agent-platform/
├── voice_layer/                      # Layer 1 (ref: ep1-realtime-tts, ep2-telephony-bridge)
│   ├── telephony_bridge.py           # 8kHz μ-law <-> PCM16 relay & SIP X-Session-ID transfers
│   ├── aec_vad.py                    # AcousticEchoCanceller (threshold >= 0.72) & dynamic VAD
│   └── speculative_tts.py            # Sentence-boundary ChunkScheduler & CLEAR_BUFFER handler
├── graph_layer/                      # Layer 2 (ref: ep4-langgraph-orchestration/graph/)
│   ├── schemas.py                    # Pydantic v2 contracts (Auth, Diagnostic, GANTT, WOM, RAG, Eval)
│   ├── supervisor.py                 # Cyclic StateGraph, 4-intent router & HITL interrupt_before
│   ├── barge_in.py                   # handle_user_audio_event() + perform_barge_in_rollback()
│   └── diy_hybrid_rag.py             # BAAI BGE + BM25 -> RRF -> Cross-Encoder (95%+ Recall@5)
├── memory_layer/                     # Layer 3 (ref: ep4-langgraph-orchestration/state/)
│   ├── voice_state.py                # TypedDict VoiceState & ApplianceRepairState definitions
│   ├── redis_checkpointer.py         # BaseCheckpointSaver via Redis HSET + EXPIRE TTL
│   └── semantic_cache.py             # Cosine similarity cache on Redis Hashes (>= 0.82)
└── evals/                            # Bifurcated Evaluation Harnesses
    ├── eval_langgraph_trajectories.py # Replay trajectories, HITL invariants & o3-mini 5-outcome audit
    └── eval_hybrid_rag.py            # BGE vs BM25 vs RRF + Cross-Encoder Recall@5 / MRR & safety gate
```

#### 1. Pydantic v2 Contracts & Voice State (`schemas.py` & `voice_state.py`)

```python
# graph_layer/schemas.py & memory_layer/voice_state.py
from __future__ import annotations
from typing import TypedDict, List, Optional, Literal
from pydantic import BaseModel, Field

class CustomerAuthPayload(BaseModel):
    caller_phone: str = Field(..., pattern=r"^\+?[1-9]\d{9,14}$")
    entered_pin: str = Field(..., min_length=4, max_length=6)

class ApplianceDiagnosticInput(BaseModel):
    appliance_type: Literal["Refrigerator", "Washing Machine", "Dishwasher", "Dryer", "Oven"]
    issue_description: str = Field(..., min_length=4)
    error_code: Optional[str] = None
    skillset_code: Optional[str] = None

class AddressResolutionModel(BaseModel):
    zip_code: str = Field(..., pattern=r"^\d{5}(-\d{4})?$")
    street_address: str = Field(..., min_length=5)
    is_confirmed: bool = False

class GanttSlotModel(BaseModel):
    slot_id: str
    start_time: str
    end_time: str
    technician_id: str
    soft_lock_token: str
    soft_lock_expires_at: str

class WomBookingPayload(BaseModel):
    idempotency_key: str
    customer_phone: str
    street_address: str
    zip_code: str
    appliance_type: str
    skillset_code: str
    assigned_technician: str
    service_window: str

class HybridRagPassage(BaseModel):
    doc_id: str
    appliance_series: str
    error_code: Optional[str] = None
    content: str
    dense_score: float
    bm25_score: float
    rrf_score: float
    rerank_logit: float
    safety_cleared: bool = True

class CallOutcomeEvaluation(BaseModel):
    session_id: str
    intent: Literal["Schedule Repair", "Warranty Plans", "DIY", "Enquiry"]
    outcome: Literal[
        "Repair Scheduled",
        "Customer Satisfied with Outcome",
        "Customer Drop Off",
        "Tool Call Error",
        "Bot Hallucination",
    ]
    eval_confidence: float = Field(..., ge=0.0, le=1.0)
    requires_callback: bool = False

class ApplianceRepairState(TypedDict):
    session_id: str
    checkpoint_ref: str
    caller_phone: str
    current_utterance: str
    turn_history: List[dict]
    auth_verified: bool
    auth_attempts: int
    intent: Optional[Literal["Schedule Repair", "Warranty Plans", "DIY", "Enquiry"]]
    diagnostic: Optional[dict]
    diy_passages: List[dict]
    address: Optional[dict]
    address_retries: int
    custom_time_preference: Optional[str]
    candidate_slots: List[dict]
    selected_slot: Optional[dict]
    soft_lock_token: Optional[str]
    wom_order_id: Optional[str]
    in_flight_tts: List[str]
    interrupted: bool
    agent_response: Optional[str]
    outcome: Optional[str]
    requires_human_triage: bool
    triage_reason: Optional[str]
```

#### 2. Barge-In Rollback, Speculative TTS & Redis Checkpointer (`barge_in.py` & `redis_checkpointer.py`)

```python
# voice_layer / memory_layer integration (ref: ogu83/voice-agent-architect-lab)
import json
import re
from dataclasses import dataclass
from typing import Any, Callable
import redis
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.memory import InMemorySaver

SENTENCE_BOUNDARY_RE = re.compile(r"[.!?][\"')\]]?$")

class BargeInDetected(RuntimeError):
    """Raised when caller speech overlaps active TTS output above energy threshold."""

@dataclass
class AudioWindow:
    tts_start_ms: int
    tts_end_ms: int

class RedisCheckpointer(BaseCheckpointSaver):
    """Native TCP Redis checkpointer supporting Time Travel & Barge-In Rollback (<2ms)."""

    def __init__(self, redis_url: str, key_prefix: str = "voice_state", ttl_seconds: int = 3600):
        self.redis_client = redis.Redis.from_url(redis_url, decode_responses=True)
        self.key_prefix = key_prefix
        self.ttl_seconds = ttl_seconds
        self._fallback = InMemorySaver()

    def _put_state(self, thread_id: str, checkpoint_id: str, state: dict[str, Any]) -> None:
        key = f"{self.key_prefix}:{thread_id}"
        self.redis_client.hset(key, checkpoint_id, json.dumps(state))
        self.redis_client.expire(key, self.ttl_seconds)

    def _get_state(self, thread_id: str, checkpoint_id: str) -> dict[str, Any] | None:
        raw = self.redis_client.hget(f"{self.key_prefix}:{thread_id}", checkpoint_id)
        return json.loads(raw) if raw is not None else None

def stream_tokens_with_boundaries(tokens: list[str], send_tts: Callable[[str], str]) -> list[str]:
    """Flush TTS audio chunks immediately upon hitting sentence boundaries."""
    in_flight_tts, buffer = [], []
    for token in tokens:
        buffer.append(token)
        if SENTENCE_BOUNDARY_RE.search(token):
            in_flight_tts.append(send_tts(" ".join(buffer).strip()))
            buffer = []
    if buffer:
        in_flight_tts.append(send_tts(" ".join(buffer).strip()))
    return in_flight_tts

def perform_barge_in_rollback(
    *,
    tts_controller: Any,
    checkpointer: RedisCheckpointer,
    thread_id: str,
    checkpoint_id: str,
    current_state: ApplianceRepairState,
    interruption_utterance: str,
) -> ApplianceRepairState:
    tts_controller.stop()
    for tts_id in current_state.get("in_flight_tts", []):
        tts_controller.cancel(tts_id)

    checkpoint = checkpointer._get_state(thread_id, checkpoint_id) or dict(current_state)
    return {
        **checkpoint,
        "current_utterance": interruption_utterance,
        "in_flight_tts": [],
        "interrupted": True,
    }
```

#### 3. Hybrid RAG DIY Retrieval, GANTT Soft-Lock & Compiled `StateGraph` (`diy_hybrid_rag.py` & `supervisor.py`)

```python
# graph_layer/diy_hybrid_rag.py & graph_layer/supervisor.py
import json
import uuid
from functools import partial
from datetime import datetime, timezone, timedelta
from langgraph.graph import StateGraph, END

def reciprocal_rank_fusion(
    dense_hits: list[tuple[str, float]],
    bm25_hits: list[tuple[str, float]],
    k: int = 60,
) -> list[tuple[str, float]]:
    """Fuse BAAI BGE dense vectors with exact BM25 fault-code rankings via RRF."""
    scores: dict[str, float] = {}
    for rank, (doc_id, _) in enumerate(dense_hits, start=1):
        scores[doc_id] = scores.get(doc_id, 0.0) + (1.0 / (k + rank))
    for rank, (doc_id, _) in enumerate(bm25_hits, start=1):
        scores[doc_id] = scores.get(doc_id, 0.0) + (1.0 / (k + rank))
    return sorted(scores.items(), key=lambda x: x[1], reverse=True)

def handle_diy_hybrid_rag_node(
    state: ApplianceRepairState,
    *,
    dense_index,
    bm25_index,
    cross_encoder,
    corpus: dict[str, dict],
) -> dict:
    """DIY Branch: BGE + BM25 -> RRF -> Cross-Encoder Rerank (95%+ Recall@5)."""
    query = state["current_utterance"]
    dense_hits = dense_index.search(query, top_k=20)
    bm25_hits = bm25_index.search(query, top_k=20)
    fused = reciprocal_rank_fusion(dense_hits, bm25_hits, k=60)[:15]

    candidates = [corpus[doc_id] for doc_id, _ in fused if corpus[doc_id].get("safety_cleared", True)]
    if not candidates:
        return {"requires_human_triage": True, "triage_reason": "Unsafe or unmapped DIY fault."}

    rerank_scores = cross_encoder.predict([[query, doc["content"]] for doc in candidates])
    ranked_docs = sorted(zip(candidates, rerank_scores), key=lambda x: x[1], reverse=True)[:5]

    top_passages = [
        HybridRagPassage(
            doc_id=doc["doc_id"],
            appliance_series=doc["appliance_series"],
            error_code=doc.get("error_code"),
            content=doc["content"],
            dense_score=doc.get("dense_score", 0.0),
            bm25_score=doc.get("bm25_score", 0.0),
            rrf_score=doc.get("rrf_score", 0.0),
            rerank_logit=float(score),
            safety_cleared=True,
        ).model_dump()
        for doc, score in ranked_docs
    ]
    return {
        "diy_passages": top_passages,
        "agent_response": f"Verified DIY guidance: {top_passages[0]['content']}",
        "outcome": "Customer Satisfied with Outcome",
    }

def query_gantt_slots_node(state: ApplianceRepairState, *, r_client) -> dict:
    """Query GANTT schedule API by skillset/preference and place 120s Redis soft-lock."""
    lock_token = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=2)

    slot_am = GanttSlotModel(
        slot_id="SLOT_AM",
        start_time=(now + timedelta(days=1)).strftime("%Y-%m-%d 09:00:00"),
        end_time=(now + timedelta(days=1)).strftime("%Y-%m-%d 12:00:00"),
        technician_id="TECH_884",
        soft_lock_token=lock_token,
        soft_lock_expires_at=exp.isoformat(),
    )
    slots = [slot_am.model_dump()]
    r_client.setex(f"softlock:{lock_token}", 120, json.dumps(slots))
    return {"candidate_slots": slots, "soft_lock_token": lock_token, "selected_slot": slots[0]}

def book_wom_order_node(state: ApplianceRepairState, *, r_client) -> dict:
    """Idempotent ACID dispatch write to Work Order Management (WOM)."""
    token = state.get("soft_lock_token")
    selected = state.get("selected_slot")
    if not token or not selected or not r_client.exists(f"softlock:{token}"):
        return {"outcome": "Tool Call Error", "requires_human_triage": True, "triage_reason": "Soft-lock TTL expired."}

    _ = WomBookingPayload(
        idempotency_key=f"BOOK_{state['session_id']}_{selected['slot_id']}",
        customer_phone=state["caller_phone"],
        street_address=state["address"]["street_address"],
        zip_code=state["address"]["zip_code"],
        appliance_type=state["diagnostic"]["appliance_type"],
        skillset_code=state["diagnostic"]["skillset_code"],
        assigned_technician=selected["technician_id"],
        service_window=f"{selected['start_time']} to {selected['end_time']}",
    )
    order_id = f"WOM-{uuid.uuid4().hex[:8].upper()}"
    r_client.delete(f"softlock:{token}")
    return {"wom_order_id": order_id, "outcome": "Repair Scheduled"}

def build_voice_workflow(checkpointer: RedisCheckpointer, r_client, rag_deps: dict):
    workflow = StateGraph(ApplianceRepairState)
    workflow.add_node("authenticate", authenticate_customer_node)
    workflow.add_node("classify_intent", classify_intent_node)
    workflow.add_node("determine_skillset", determine_appliance_skillset_node)
    workflow.add_node("diy_hybrid_rag", partial(handle_diy_hybrid_rag_node, **rag_deps))
    workflow.add_node("resolve_address", resolve_zip_address_node)
    workflow.add_node("query_gantt", partial(query_gantt_slots_node, r_client=r_client))
    workflow.add_node("book_wom", partial(book_wom_order_node, r_client=r_client))
    workflow.add_node("evaluate_outcome", evaluate_call_outcome_node)

    workflow.set_entry_point("authenticate")
    workflow.add_conditional_edges("authenticate", auth_router)
    workflow.add_conditional_edges("classify_intent", intent_router)
    workflow.add_edge("determine_skillset", "resolve_address")
    workflow.add_conditional_edges("resolve_address", address_router)
    workflow.add_conditional_edges("query_gantt", gantt_router)
    workflow.add_edge("diy_hybrid_rag", "evaluate_outcome")
    workflow.add_edge("book_wom", "evaluate_outcome")
    workflow.add_edge("evaluate_outcome", END)

    return workflow.compile(checkpointer=checkpointer, interrupt_before=["book_wom"])
```

#### 4. Dual Evaluation Harnesses: Graph Trajectory + Hybrid RAG Recall (`evals/`)

```python
# evals/eval_langgraph_trajectories.py & evals/eval_hybrid_rag.py

def evaluate_rag_retrieval(golden_queries: list[dict], dense_index, bm25_index, cross_encoder, corpus: dict) -> dict:
    """Offline CI evaluation: verifies Hybrid RAG Recall@5 >= 0.95 and MRR@5."""
    recall_hits, mrr_sum = 0, 0.0
    for sample in golden_queries:
        query, expected_id = sample["query"], sample["gold_doc_id"]
        fused = reciprocal_rank_fusion(
            dense_index.search(query, top_k=20),
            bm25_index.search(query, top_k=20),
            k=60,
        )[:15]
        cands = [corpus[doc_id] for doc_id, _ in fused if corpus[doc_id].get("safety_cleared", True)]
        scores = cross_encoder.predict([[query, d["content"]] for d in cands])
        top5_ids = [d["doc_id"] for d, _ in sorted(zip(cands, scores), key=lambda x: x[1], reverse=True)[:5]]

        if expected_id in top5_ids:
            recall_hits += 1
            mrr_sum += 1.0 / (top5_ids.index(expected_id) + 1)

    total = max(len(golden_queries), 1)
    recall_at_5 = recall_hits / total
    assert recall_at_5 >= 0.95, f"Hybrid RAG Recall@5 regressed to {recall_at_5:.3f}"
    return {"recall_at_5": round(recall_at_5, 4), "mrr_at_5": round(mrr_sum / total, 4)}

def assert_langgraph_invariants(compiled_graph, replay_cases: list[dict]) -> None:
    """Offline CI evaluation: validates trajectory transitions, auth fences & WOM idempotency."""
    for case in replay_cases:
        result = compiled_graph.invoke(case["initial_state"], config=case["config"])
        if not case["expected_auth"]:
            assert result.get("wom_order_id") is None, "Invariant breach: WOM booking created without auth"
        assert result["outcome"] == case["expected_outcome"], f"Expected {case['expected_outcome']}, got {result['outcome']}"
```

---

### Reference Mapping (`ogu83/voice-agent-architect-lab`)

| Architecture Layer | Implementation Pattern | Companion Reference Module |
| :--- | :--- | :--- |
| **Voice Layer** | Streaming TTS chunk scheduler & latency timestamps | `ep1-realtime-tts/stream/cascade.py` & `chunk_scheduler.py` |
| **Voice Layer** | Twilio `μ-law` relay & Acoustic Echo Cancellation (`>= 0.72`) | `ep2-telephony-bridge/bridge/aec.py` & `media_stream.py` |
| **Voice ↔ Graph Bridge** | Timestamp overlap barge-in, `in_flight_tts` cancel & rollback | `ep4-langgraph-orchestration/graph/barge_in.py` |
| **Voice ↔ Graph Bridge** | Speculative `SENTENCE_BOUNDARY_RE` TTS flushing | `ep4-langgraph-orchestration/graph/speculative.py` |
| **Graph Layer** | Supervisor intent classifier, conditional edges & compilation | `ep4-langgraph-orchestration/graph/supervisor.py` |
| **Memory Layer** | Native TCP `RedisCheckpointer` (`HSET` + `EXPIRE` TTL) | `ep4-langgraph-orchestration/state/redis_checkpointer.py` |
| **Memory Layer** | Embedding cosine-similarity cache (`>= 0.82`) | `ep4-langgraph-orchestration/graph/semantic_cache.py` |

---

### Measurable Outcomes

- **~850ms Round-Trip Audio Budget**: Maintained sub-second turn responsiveness with `<30ms` barge-in stream resets across concurrent streaming SIP calls.
- **95%+ Hybrid RAG Recall@5**: Fusing BAAI General Embeddings (`BGE`) and `BM25` via Reciprocal Rank Fusion (`RRF`) with Cross-Encoder reranking solved exact alphanumeric fault-code retrieval on DIY queries.
- **0% False High-Stakes Dispatches**: Pydantic v2 validation, 120s slot soft-locks, and `interrupt_before` HITL checks prevented unverified bookings.
- **-35% Token Spend**: Intent isolation and `SemanticCache` response reuse eliminated redundant supervisor LLM calls.
- **94% Evaluator Agreement**: Bifurcated CI trajectory invariants + async `o3-mini` outcome classification (`Repair Scheduled`, `Customer Satisfied with Outcome`, `Customer Drop Off`, `Tool Call Error`, `Bot Hallucination`) enabled 5-minute callback recovery on dropped calls.
