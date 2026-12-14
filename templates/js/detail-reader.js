/**
 * DetailReader — reusable modal reader for Work case studies and Project articles.
 * Supports resize (drag handle), zoom (+/-/Reset Zoom), fullscreen with collapsible
 * left-side Table of Contents, non-destructive in-article search (Cmd/Ctrl+F),
 * scrollspy, keyboard accessibility, and light dismiss.
 *
 * Usage:
 *   var reader = new DetailReader({ workData: [...], blogs: [...] });
 *   reader.openWork(idOrIndex);
 *   reader.openBlog(id);
 *   reader.close();
 */
(function () {
  'use strict';

  /* ---------- SHARED READER ENHANCERS (TOC + IN-ARTICLE SEARCH) ---------- */

  function slugifyHeading(text) {
    return (text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'section';
  }

  function isEditableTarget(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function scrollElementIntoContainer(targetElOrRect, scrollArea, offsetPx) {
    if (!scrollArea) return;
    var targetRect = typeof targetElOrRect.getBoundingClientRect === 'function'
      ? targetElOrRect.getBoundingClientRect()
      : targetElOrRect;
    var areaRect = scrollArea.getBoundingClientRect();
    var targetTop = scrollArea.scrollTop + (targetRect.top - areaRect.top) - (offsetPx || 20);
    scrollArea.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
  }

  function createTocController(opts) {
    var wrapper = opts.wrapper;
    var content = opts.content;
    var scrollArea = opts.scrollArea;
    var tocNav = opts.tocNav;
    var sidebar = opts.sidebar;
    var observer = null;
    var links = [];

    function setActiveLink(targetId) {
      links.forEach(function (link) {
        var isMatch = link.getAttribute('data-target-id') === targetId;
        link.classList.toggle('target-current', isMatch);
        link.setAttribute('aria-current', isMatch ? 'true' : 'false');
        if (isMatch && sidebar && sidebar.offsetParent !== null) {
          var sRect = sidebar.getBoundingClientRect();
          var lRect = link.getBoundingClientRect();
          if (lRect.top < sRect.top + 36 || lRect.bottom > sRect.bottom - 20) {
            link.scrollIntoView({ block: 'nearest' });
          }
        }
      });
    }

    function destroy() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      links = [];
      if (tocNav) tocNav.innerHTML = '';
      if (wrapper) wrapper.classList.remove('has-toc');
    }

    function refresh() {
      destroy();
      if (!content || !tocNav || !wrapper) return;

      var scope = content.querySelector('.dr-article') || content;
      var headings = scope.querySelectorAll('h2, h3, h4');
      if (!headings.length) return;

      var usedIds = {};
      var frag = document.createDocumentFragment();
      var observedHeadings = [];

      headings.forEach(function (h) {
        var label = (h.textContent || '').trim();
        if (!label) return;
        var baseId = slugifyHeading(label);
        var uniqueId = baseId;
        var counter = 2;
        while (usedIds[uniqueId]) {
          uniqueId = baseId + '-' + counter;
          counter += 1;
        }
        usedIds[uniqueId] = true;
        h.id = uniqueId;
        h.setAttribute('tabindex', '-1');

        var link = document.createElement('a');
        link.href = '#' + uniqueId;
        link.className = 'dr-toc-link dr-toc-' + h.tagName.toLowerCase();
        link.setAttribute('data-target-id', uniqueId);
        link.setAttribute('aria-current', 'false');
        link.textContent = label;
        link.addEventListener('click', function (e) {
          e.preventDefault();
          scrollElementIntoContainer(h, scrollArea, 20);
          setActiveLink(uniqueId);
          try { h.focus({ preventScroll: true }); } catch (err) {}
          if (window.history && window.history.replaceState) {
            window.history.replaceState(null, '', window.location.pathname + window.location.search + '#' + uniqueId);
          }
        });

        frag.appendChild(link);
        links.push(link);
        observedHeadings.push(h);
      });

      if (!links.length) return;
      tocNav.appendChild(frag);
      wrapper.classList.add('has-toc');
      setActiveLink(observedHeadings[0].id);

      if (typeof IntersectionObserver !== 'undefined' && scrollArea) {
        observer = new IntersectionObserver(function (entries) {
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].isIntersecting) {
              setActiveLink(entries[i].target.id);
              break;
            }
          }
        }, {
          root: scrollArea,
          rootMargin: '-10% 0px -75% 0px',
          threshold: 0
        });
        observedHeadings.forEach(function (h) { observer.observe(h); });
      }
    }

    return { refresh: refresh, destroy: destroy };
  }

  function createSearchController(opts) {
    var content = opts.content;
    var scrollArea = opts.scrollArea;
    var searchBar = opts.searchBar;
    var searchInput = opts.searchInput;
    var countEl = opts.countEl;
    var prevBtn = opts.prevBtn;
    var nextBtn = opts.nextBtn;
    var closeBtn = opts.closeBtn;
    var toggleBtn = opts.toggleBtn;

    var supportsCustomHighlight =
      typeof CSS !== 'undefined' &&
      CSS.highlights &&
      typeof Highlight !== 'undefined' &&
      typeof Range !== 'undefined';

    var cachedTextNodes = null;
    var matchRanges = [];
    var fallbackMarks = [];
    var activeIndex = -1;

    function collectTextNodes() {
      var walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          var parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          var tag = parent.tagName.toUpperCase();
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
            return NodeFilter.FILTER_REJECT;
          }
          if (parent.closest('svg, .mermaid, .code-copy-btn')) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      var nodes = [];
      var cur = walker.nextNode();
      while (cur) {
        nodes.push(cur);
        cur = walker.nextNode();
      }
      return nodes;
    }

    function clearFallbackMarks() {
      if (!fallbackMarks.length) return;
      for (var i = 0; i < fallbackMarks.length; i++) {
        var mark = fallbackMarks[i];
        var parent = mark.parentNode;
        if (!parent) continue;
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
        parent.normalize();
      }
      fallbackMarks = [];
      cachedTextNodes = null;
    }

    function clearHighlights() {
      if (supportsCustomHighlight) {
        try {
          CSS.highlights.delete('dr-search-matches');
          CSS.highlights.delete('dr-search-current');
        } catch (e) {}
      }
      clearFallbackMarks();
      matchRanges = [];
      activeIndex = -1;
      updateCounter();
    }

    function updateCounter() {
      if (!countEl) return;
      if (!searchInput || !searchInput.value.trim()) {
        countEl.textContent = '0 / 0';
        return;
      }
      countEl.textContent = matchRanges.length
        ? (activeIndex + 1) + ' / ' + matchRanges.length
        : '0 / 0';
    }

    function highlightCurrentMatch() {
      if (!matchRanges.length || activeIndex < 0 || activeIndex >= matchRanges.length) {
        updateCounter();
        return;
      }
      if (supportsCustomHighlight) {
        var currentRange = matchRanges[activeIndex];
        var activeHl = new Highlight(currentRange);
        activeHl.priority = 1;
        CSS.highlights.set('dr-search-current', activeHl);
        scrollElementIntoContainer(currentRange.getBoundingClientRect(), scrollArea, 60);
      } else {
        fallbackMarks.forEach(function (m, idx) {
          m.classList.toggle('is-current', idx === activeIndex);
        });
        scrollElementIntoContainer(fallbackMarks[activeIndex], scrollArea, 60);
      }
      updateCounter();
    }

    function runSearch(query) {
      clearHighlights();
      var term = (query || '').trim().toLowerCase();
      if (!term || !content) return;

      if (!cachedTextNodes) {
        cachedTextNodes = collectTextNodes();
      }

      if (supportsCustomHighlight) {
        for (var i = 0; i < cachedTextNodes.length; i++) {
          var node = cachedTextNodes[i];
          var lower = (node.nodeValue || '').toLowerCase();
          var pos = lower.indexOf(term);
          while (pos !== -1) {
            var r = new Range();
            r.setStart(node, pos);
            r.setEnd(node, pos + term.length);
            matchRanges.push(r);
            pos = lower.indexOf(term, pos + term.length);
          }
        }
        if (matchRanges.length) {
          var allHl = new Highlight();
          for (var j = 0; j < matchRanges.length; j++) {
            allHl.add(matchRanges[j]);
          }
          allHl.priority = 0;
          CSS.highlights.set('dr-search-matches', allHl);
          activeIndex = 0;
          highlightCurrentMatch();
        } else {
          updateCounter();
        }
      } else {
        var nodesSnapshot = collectTextNodes();
        for (var k = 0; k < nodesSnapshot.length; k++) {
          var textNode = nodesSnapshot[k];
          var text = textNode.nodeValue || '';
          var idxPos = text.toLowerCase().indexOf(term);
          if (idxPos === -1) continue;

          var frag = document.createDocumentFragment();
          var lastIdx = 0;
          while (idxPos !== -1) {
            if (idxPos > lastIdx) {
              frag.appendChild(document.createTextNode(text.slice(lastIdx, idxPos)));
            }
            var mark = document.createElement('mark');
            mark.className = 'dr-search-mark';
            mark.textContent = text.slice(idxPos, idxPos + term.length);
            frag.appendChild(mark);
            fallbackMarks.push(mark);
            matchRanges.push(mark);
            lastIdx = idxPos + term.length;
            idxPos = text.toLowerCase().indexOf(term, lastIdx);
          }
          if (lastIdx < text.length) {
            frag.appendChild(document.createTextNode(text.slice(lastIdx)));
          }
          textNode.parentNode.replaceChild(frag, textNode);
        }
        if (matchRanges.length) {
          activeIndex = 0;
          highlightCurrentMatch();
        } else {
          updateCounter();
        }
      }
    }

    function step(delta) {
      if (!matchRanges.length) return;
      activeIndex = (activeIndex + delta + matchRanges.length) % matchRanges.length;
      highlightCurrentMatch();
    }

    function isOpen() {
      return !!(searchBar && searchBar.classList.contains('is-open'));
    }

    function open() {
      if (!searchBar || !searchInput) return;
      searchBar.classList.add('is-open');
      if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
      searchInput.focus();
      searchInput.select();
      if (searchInput.value.trim()) {
        runSearch(searchInput.value);
      }
    }

    function close() {
      clearHighlights();
      if (searchBar) searchBar.classList.remove('is-open');
      if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
      if (searchInput) searchInput.value = '';
    }

    function invalidateCache() {
      cachedTextNodes = null;
      clearHighlights();
    }

    if (toggleBtn) {
      toggleBtn.addEventListener('click', function () {
        if (isOpen()) {
          close();
        } else {
          open();
        }
      });
    }
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        runSearch(searchInput.value);
      });
      searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
          if (opts.onEscapeFocusTarget && opts.onEscapeFocusTarget.focus) {
            opts.onEscapeFocusTarget.focus();
          }
        }
      });
    }
    if (prevBtn) prevBtn.addEventListener('click', function () { step(-1); });
    if (nextBtn) nextBtn.addEventListener('click', function () { step(1); });
    if (closeBtn) closeBtn.addEventListener('click', close);

    return {
      open: open,
      close: close,
      isOpen: isOpen,
      step: step,
      invalidateCache: invalidateCache
    };
  }

  /* ---------- DETAIL READER CONSTRUCTOR ---------- */

  var DetailReader = function (options) {
    options = options || {};
    this.workData = options.workData || [];
    this.blogs = options.blogs || [];
    this.type = null;      // 'work' | 'blog'
    this.currentId = null;
    this.currentType = null;
    this.history = [];     // navigation stack for linked cards
    this.zoom = 100;
    this.isFullscreen = false;
    this.isResizing = false;
    this.startX = 0;
    this.startY = 0;
    this.startW = 0;
    this.startH = 0;
    this.focusTrapEl = null;

    this._buildModal();
    this._bindEvents();
  };

  /* ---------- DOM CONSTRUCTION ---------- */

  DetailReader.prototype._buildModal = function () {
    var overlay = document.createElement('div');
    overlay.className = 'detail-reader-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'detail-reader-heading');

    overlay.innerHTML =
      '<div class="detail-reader-wrapper">' +
        '<div class="detail-reader-toolbar">' +
          '<button class="dr-zoom-btn dr-back-btn" title="Back to previous card (Backspace)" aria-label="Go back" style="display:none;">← Back</button>' +
          '<button class="dr-zoom-btn dr-zoom-out" title="Zoom out (-)" aria-label="Zoom out">−</button>' +
          '<span class="dr-zoom-label">100%</span>' +
          '<button class="dr-zoom-btn dr-zoom-in" title="Zoom in (+)" aria-label="Zoom in">+</button>' +
          '<button class="dr-zoom-btn dr-zoom-fit" title="Reset zoom (0)" aria-label="Reset zoom">Reset Zoom</button>' +
          '<button class="dr-zoom-btn dr-search-toggle-btn" title="Search in article (Ctrl/Cmd+F)" aria-label="Search in article" aria-expanded="false">🔍 Search</button>' +
          '<button class="dr-zoom-btn dr-fullscreen-btn" title="Toggle full screen (F)" aria-label="Toggle full screen">⤢ Fullscreen</button>' +
          '<button class="detail-reader-close" title="Close (Escape)" aria-label="Close">&times;</button>' +
        '</div>' +
        '<div class="dr-search-bar" role="search" aria-label="Search within article">' +
          '<input type="search" class="dr-search-input" placeholder="Search in article (Enter: next, Shift+Enter: prev)" aria-label="Search in article" />' +
          '<span class="dr-search-count" aria-live="polite">0 / 0</span>' +
          '<button type="button" class="dr-zoom-btn dr-search-prev" title="Previous match (Shift+Enter)" aria-label="Previous match">↑</button>' +
          '<button type="button" class="dr-zoom-btn dr-search-next" title="Next match (Enter)" aria-label="Next match">↓</button>' +
          '<button type="button" class="dr-zoom-btn dr-search-close" title="Close search (Esc)" aria-label="Close search">&times;</button>' +
        '</div>' +
        '<div class="detail-reader-body">' +
          '<aside class="dr-toc-sidebar" aria-label="Table of contents">' +
            '<div class="dr-toc-header"><span class="dr-toc-title">On This Page</span></div>' +
            '<nav class="dr-toc-nav" aria-label="Article sections"></nav>' +
          '</aside>' +
          '<div class="detail-reader-scroll">' +
            '<div class="detail-reader-content" id="detail-reader-heading"></div>' +
          '</div>' +
        '</div>' +
        '<div class="detail-reader-resize-handle" title="Drag to resize"></div>' +
      '</div>';

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.wrapper = overlay.querySelector('.detail-reader-wrapper');
    this.scrollArea = overlay.querySelector('.detail-reader-scroll');
    this.content = overlay.querySelector('.detail-reader-content');
    this.zoomLabel = overlay.querySelector('.dr-zoom-label');
    this.resizeHandle = overlay.querySelector('.detail-reader-resize-handle');
    this.backBtn = overlay.querySelector('.dr-back-btn');

    this.toc = createTocController({
      wrapper: this.wrapper,
      content: this.content,
      scrollArea: this.scrollArea,
      sidebar: overlay.querySelector('.dr-toc-sidebar'),
      tocNav: overlay.querySelector('.dr-toc-nav')
    });

    this.search = createSearchController({
      content: this.content,
      scrollArea: this.scrollArea,
      searchBar: overlay.querySelector('.dr-search-bar'),
      searchInput: overlay.querySelector('.dr-search-input'),
      countEl: overlay.querySelector('.dr-search-count'),
      prevBtn: overlay.querySelector('.dr-search-prev'),
      nextBtn: overlay.querySelector('.dr-search-next'),
      closeBtn: overlay.querySelector('.dr-search-close'),
      toggleBtn: overlay.querySelector('.dr-search-toggle-btn'),
      onEscapeFocusTarget: overlay.querySelector('.dr-search-toggle-btn')
    });
  };

  /* ---------- EVENT BINDING ---------- */

  DetailReader.prototype._bindEvents = function () {
    var self = this;

    // Back button
    if (this.backBtn) {
      this.backBtn.addEventListener('click', function () { self.goBack(); });
    }

    // Close button
    this.overlay.querySelector('.detail-reader-close').addEventListener('click', function () { self.close(); });

    // Close on backdrop click (light dismiss) — only when clicking outside the body of content
    var mouseDownOnBackdrop = false;
    this.overlay.addEventListener('mousedown', function (e) {
      mouseDownOnBackdrop = (e.target === self.overlay);
    });
    this.overlay.addEventListener('click', function (e) {
      if (e.target === self.overlay && mouseDownOnBackdrop) {
        self.close();
      }
      mouseDownOnBackdrop = false;
    });

    // Zoom & fullscreen buttons
    this.overlay.querySelector('.dr-zoom-out').addEventListener('click', function () { self.zoomBy(-10); });
    this.overlay.querySelector('.dr-zoom-in').addEventListener('click', function () { self.zoomBy(10); });
    this.overlay.querySelector('.dr-zoom-fit').addEventListener('click', function () { self.zoomFit(); });
    this.overlay.querySelector('.dr-fullscreen-btn').addEventListener('click', function () { self.toggleFullscreen(); });

    // Keyboard shortcuts (capture phase so Cmd/Ctrl+F intercepts before native browser find exits fullscreen)
    document.addEventListener('keydown', function (e) {
      if (!self.overlay.classList.contains('active')) return;
      var lb = document.getElementById('lightbox-root');
      if (lb && lb.classList.contains('active')) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        if (self.search) self.search.open();
        return;
      }

      if (e.key === 'Escape') {
        if (self.search && self.search.isOpen()) {
          e.preventDefault();
          self.search.close();
          return;
        }
        self.close();
        return;
      }

      if (isEditableTarget(document.activeElement)) return;

      if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) {
        if (self.history && self.history.length > 0) {
          self.goBack();
          e.preventDefault();
          return;
        }
      }
      if (e.key === '+' || e.key === '=') { self.zoomBy(10); e.preventDefault(); }
      if (e.key === '-' || e.key === '_') { self.zoomBy(-10); e.preventDefault(); }
      if (e.key === '0') { self.zoomFit(); e.preventDefault(); }
      if (e.key === 'f' || e.key === 'F') { self.toggleFullscreen(); e.preventDefault(); }
      if (e.key === '/') {
        e.preventDefault();
        if (self.search) self.search.open();
      }
    }, true);

    // Tab trapping
    this.overlay.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return;
      self._trapTab(e);
    });

    // Resize drag
    this.resizeHandle.addEventListener('mousedown', function (e) { self._startResize(e); });
    document.addEventListener('mousemove', function (e) { self._onResize(e); });
    document.addEventListener('mouseup', function () { self._endResize(); });

    // Touch resize
    this.resizeHandle.addEventListener('touchstart', function (e) { self._startResize(e.touches[0]); });
    document.addEventListener('touchmove', function (e) {
      if (self.isResizing && e.touches[0]) self._onResize(e.touches[0]);
    });
    document.addEventListener('touchend', function () { self._endResize(); });
  };

  /* ---------- DATA SYNC & LOOKUP ---------- */

  DetailReader.prototype._syncData = function () {
    if ((!this.workData || !this.workData.length) && window.WORK_DATA) {
      this.workData = window.WORK_DATA;
    }
    if ((!this.blogs || !this.blogs.length) && window.BLOG_DATA) {
      this.blogs = window.BLOG_DATA;
    }
  };

  DetailReader.prototype._findItem = function (idOrIndex, preferredType) {
    this._syncData();
    var item = null;

    if (preferredType === 'work') {
      if (typeof idOrIndex === 'number' || (!isNaN(parseInt(idOrIndex, 10)) && typeof idOrIndex !== 'string')) {
        item = this.workData[idOrIndex];
      } else {
        item = this.workData.find(function (w) { return w.id === idOrIndex; });
        if (!item && typeof idOrIndex === 'string') {
          var num = parseInt(idOrIndex, 10);
          if (!isNaN(num) && this.workData[num]) item = this.workData[num];
        }
      }
      if (item) return { item: item, type: 'work' };
    } else if (preferredType === 'blog' || preferredType === 'project') {
      item = this.blogs.find(function (b) { return b.id === idOrIndex; });
      if (item) return { item: item, type: 'blog' };
    }

    // Generic lookup across both sets
    item = (this.workData || []).find(function (w) { return w.id === idOrIndex; });
    if (item) return { item: item, type: 'work' };

    item = (this.blogs || []).find(function (b) { return b.id === idOrIndex; });
    if (item) return { item: item, type: 'blog' };

    return null;
  };

  /* ---------- OPEN / CLOSE / NAVIGATION ---------- */

  DetailReader.prototype.openItem = function (idOrEntry, preferredType, pushHistory) {
    this._syncData();
    var match = null;

    if (typeof idOrEntry === 'object' && idOrEntry !== null) {
      var itemType = preferredType || idOrEntry.type || (idOrEntry.company ? 'work' : 'blog');
      match = { item: idOrEntry, type: itemType };
    } else {
      match = this._findItem(idOrEntry, preferredType);
    }

    if (!match || !match.item) return;

    var entry = match.item;
    var type = match.type;
    var isModalActive = this.overlay.classList.contains('active');

    if (pushHistory && isModalActive && this.currentId && this.currentId !== entry.id) {
      this.history.push({ id: this.currentId, type: this.currentType });
    } else if (!isModalActive) {
      this.history = [];
    }

    this.currentId = entry.id;
    this.currentType = type;
    this.type = type;
    this._updateBackButton();

    var html = '';
    if (type === 'work') {
      var metricsHtml = '';
      if (entry.metrics && entry.metrics.length) {
        metricsHtml = '<div class="dr-metrics-row">';
        entry.metrics.forEach(function (m) {
          metricsHtml += '<span class="dr-metric-pill">✦ ' + this._esc(m) + '</span>';
        }.bind(this));
        metricsHtml += '</div>';
      }

      var tagsHtml = '';
      var tags = entry.techStack || entry.tags || [];
      if (tags && tags.length) {
        tagsHtml = '<div class="dr-tags">';
        tags.forEach(function (t) {
          tagsHtml += '<span class="dr-tag">#' + this._esc(t) + '</span>';
        }.bind(this));
        tagsHtml += '</div>';
      }

      var bodyHtml = '';
      if (entry.content) {
        bodyHtml = '<div class="dr-article">' + entry.content + '</div>';
      } else if (entry.bullets && entry.bullets.length) {
        bodyHtml = '<div class="dr-section"><ul class="dr-bullets">' + this._bullets(entry.bullets) + '</ul></div>';
      }

      html =
        '<h1 class="dr-title">' + this._esc(entry.title || entry.role) + '</h1>' +
        '<div class="dr-subtitle">' +
          '<span class="dr-company">' + this._esc(entry.company) + '</span>' +
          '<span class="dr-meta">' + this._esc(entry.role) + ' &bull; ' + this._esc(entry.period || '') + (entry.location ? ' &bull; ' + this._esc(entry.location) : '') + '</span>' +
        '</div>' +
        (entry.category ? '<div class="dr-category-badge">' + this._esc(entry.category) + '</div>' : '') +
        metricsHtml +
        tagsHtml +
        bodyHtml;
    } else {
      var tags = '';
      if (entry.tags && entry.tags.length) {
        tags = '<div class="dr-tags">';
        entry.tags.forEach(function (t) { tags += '<span class="dr-tag">#' + this._esc(t) + '</span>'; }.bind(this));
        tags += '</div>';
      }

      var metaInfo = this._esc(entry.date || '') + ' &bull; ' + this._esc(entry.readTime || '5 min read');
      if (entry.topic) {
        metaInfo = '<span class="dr-category-badge" style="margin-right:0.6rem;margin-bottom:0;">' + this._esc(entry.topic) + '</span> ' + metaInfo;
      }

      html =
        '<h1 class="dr-title">' + this._esc(entry.title) + '</h1>' +
        '<div class="dr-subtitle" style="margin-bottom:1rem;">' + metaInfo + '</div>' +
        tags +
        '<div class="dr-article">' + (entry.content || '') + '</div>';
    }

    html += this._renderRelatedSection(entry.related_items);

    if (this.search) this.search.close();
    this.content.innerHTML = html;
    if (this.search) this.search.invalidateCache();
    this._bindRelatedClicks();
    this._initCodeAndDiagrams();
    if (this.toc) this.toc.refresh();
    this._show();
  };

  DetailReader.prototype._initCodeAndDiagrams = function () {
    var self = this;

    // Trigger Prism syntax highlighting for code blocks
    function highlightCode() {
      if (typeof Prism !== 'undefined') {
        try {
          Prism.highlightAllUnder(self.content);
        } catch (e) {
          console.warn('Prism highlight failed:', e);
        }
      } else {
        setTimeout(highlightCode, 200);
      }
    }
    highlightCode();

    // Render Mermaid diagrams
    var diagrams = this.content.querySelectorAll('.mermaid');
    if (diagrams.length) {
      function renderMermaid() {
        if (typeof mermaid !== 'undefined') {
          try {
            mermaid.run({
              nodes: self.content.querySelectorAll('.mermaid')
            });
          } catch (e) {
            console.warn('Mermaid render failed:', e);
          }
        } else {
          setTimeout(renderMermaid, 200);
        }
      }
      renderMermaid();
    }
  };

  DetailReader.prototype._renderRelatedSection = function (relatedItems) {
    if (!relatedItems || !relatedItems.length) return '';
    var out =
      '<div class="dr-related-section">' +
        '<div class="dr-related-header">' +
          '<h3 class="dr-related-title">🔗 Connected Case Studies & Deep Dives</h3>' +
          '<p class="dr-related-hint">Explore related production architectures and system implementations</p>' +
        '</div>' +
        '<div class="dr-related-grid">';

    for (var i = 0; i < relatedItems.length; i++) {
      var rel = relatedItems[i];
      var isWork = (rel.type === 'work');
      var badge = isWork ? '💼 Production Work' : '🚀 Deep Dive Project';
      var subtitle = rel.company || rel.category || '';
      out +=
        '<div class="dr-related-card" data-id="' + this._esc(rel.id) + '" role="button" tabindex="0" aria-label="Open connected study: ' + this._esc(rel.title) + '">' +
          '<div class="dr-related-card-top">' +
            '<span class="dr-related-card-badge ' + (isWork ? 'badge-work' : 'badge-project') + '">' + badge + '</span>' +
            (rel.readTime ? '<span class="dr-related-card-time">' + this._esc(rel.readTime) + '</span>' : '') +
          '</div>' +
          '<h4 class="dr-related-card-title">' + this._esc(rel.title) + '</h4>' +
          (subtitle ? '<div class="dr-related-card-meta">' + this._esc(subtitle) + '</div>' : '') +
          '<div class="dr-related-card-action">Explore Connected Study &rarr;</div>' +
        '</div>';
    }

    out += '</div></div>';
    return out;
  };

  DetailReader.prototype._bindRelatedClicks = function () {
    var self = this;
    var relCards = this.content.querySelectorAll('.dr-related-card');
    relCards.forEach(function (card) {
      function triggerRel(e) {
        e.preventDefault();
        e.stopPropagation();
        var id = card.getAttribute('data-id');
        if (id) self.openLinked(id);
      }
      card.addEventListener('click', triggerRel);
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') triggerRel(e);
      });
    });
  };

  DetailReader.prototype.openWork = function (idOrIndex) {
    this.openItem(idOrIndex, 'work', false);
  };

  DetailReader.prototype.openBlog = function (id) {
    this.openItem(id, 'blog', false);
  };

  DetailReader.prototype.openLinked = function (id) {
    this.openItem(id, null, true);
  };

  DetailReader.prototype.goBack = function () {
    if (!this.history || !this.history.length) return;
    var prev = this.history.pop();
    this._updateBackButton();
    this.openItem(prev.id, prev.type, false);
  };

  DetailReader.prototype._updateBackButton = function () {
    if (!this.backBtn) return;
    if (this.history && this.history.length > 0) {
      this.backBtn.style.display = 'inline-flex';
      this.backBtn.textContent = '← Back';
      this.backBtn.title = 'Back to previous study (Backspace)';
    } else {
      this.backBtn.style.display = 'none';
    }
  };

  DetailReader.prototype.close = function () {
    if (this.search) this.search.close();
    if (this.toc) this.toc.destroy();
    this.overlay.classList.remove('active');
    document.body.style.overflow = '';
    if (this.isFullscreen) {
      this.toggleFullscreen();
    }
    this.zoomFit();
    this.history = [];
    this.currentId = null;
    this.currentType = null;
    this._updateBackButton();
    if (this.focusTrapEl && this.focusTrapEl.focus) this.focusTrapEl.focus();
    this.focusTrapEl = null;
  };

  DetailReader.prototype.toggleFullscreen = function () {
    this.isFullscreen = !this.isFullscreen;
    this.wrapper.classList.toggle('is-fullscreen', this.isFullscreen);
    if (this.isFullscreen) {
      this.wrapper.style.width = '';
      this.wrapper.style.height = '';
    }
    var btn = this.overlay.querySelector('.dr-fullscreen-btn');
    if (btn) {
      btn.innerHTML = this.isFullscreen ? '⤡ Restore' : '⤢ Fullscreen';
      btn.title = this.isFullscreen ? 'Restore window size (F)' : 'Toggle full screen (F)';
    }
  };

  DetailReader.prototype._show = function () {
    this.focusTrapEl = document.activeElement;
    this.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    this.zoomFit();
    this.scrollArea.scrollTop = 0;
    var closeBtn = this.overlay.querySelector('.detail-reader-close');
    if (closeBtn) closeBtn.focus();
  };

  /* ---------- ZOOM ---------- */

  DetailReader.prototype.zoomBy = function (delta) {
    this.zoom = Math.min(200, Math.max(50, this.zoom + delta));
    this._applyZoom();
  };

  DetailReader.prototype.zoomFit = function () {
    this.zoom = 100;
    this._applyZoom();
  };

  DetailReader.prototype._applyZoom = function () {
    this.content.style.transform = 'scale(' + (this.zoom / 100) + ')';
    this.content.style.transformOrigin = this.zoom > 100 ? 'top left' : 'top center';
    this.zoomLabel.textContent = this.zoom + '%';
  };

  /* ---------- RESIZE ---------- */

  DetailReader.prototype._startResize = function (e) {
    this.isResizing = true;
    this.startX = e.clientX;
    this.startY = e.clientY;
    var rect = this.wrapper.getBoundingClientRect();
    this.startW = rect.width;
    this.startH = rect.height;
    e.preventDefault();
  };

  DetailReader.prototype._onResize = function (e) {
    if (!this.isResizing) return;
    var dw = e.clientX - this.startX;
    var dh = e.clientY - this.startY;
    var newW = Math.max(400, this.startW + dw);
    var newH = Math.max(300, this.startH + dh);
    this.wrapper.style.width = newW + 'px';
    this.wrapper.style.height = newH + 'px';
  };

  DetailReader.prototype._endResize = function () {
    this.isResizing = false;
  };

  /* ---------- TAB TRAP ---------- */

  DetailReader.prototype._trapTab = function (e) {
    var focusable = this.overlay.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first) { last.focus(); e.preventDefault(); }
    } else {
      if (document.activeElement === last) { first.focus(); e.preventDefault(); }
    }
  };

  /* ---------- HELPERS ---------- */

  DetailReader.prototype._esc = function (str) {
    if (str === null || str === undefined) return '';
    var div = document.createElement('div');
    div.appendChild(document.createTextNode(str));
    return div.innerHTML;
  };

  DetailReader.prototype._bullets = function (bullets) {
    if (!bullets || !bullets.length) return '';
    var out = '';
    for (var i = 0; i < bullets.length; i++) {
      out += '<li>' + this._esc(bullets[i]) + '</li>';
    }
    return out;
  };

  /* ---------- SHARED ENHANCER FOR SERVER-RENDERED MODAL ---------- */

  DetailReader.attachEnhancements = function (opts) {
    var toc = createTocController({
      wrapper: opts.wrapper,
      content: opts.content,
      scrollArea: opts.scrollArea,
      sidebar: opts.sidebar,
      tocNav: opts.tocNav
    });
    toc.refresh();

    var search = createSearchController({
      content: opts.content,
      scrollArea: opts.scrollArea,
      searchBar: opts.searchBar,
      searchInput: opts.searchInput,
      countEl: opts.countEl,
      prevBtn: opts.prevBtn,
      nextBtn: opts.nextBtn,
      closeBtn: opts.closeBtn,
      toggleBtn: opts.toggleBtn,
      onEscapeFocusTarget: opts.toggleBtn
    });

    return { toc: toc, search: search, isEditableTarget: isEditableTarget };
  };

  /* ---------- GLOBAL CARD CLICK DELEGATION ---------- */

  var _delegationInitialized = false;
  DetailReader.initGlobalCardDelegation = function () {
    if (_delegationInitialized || typeof document === 'undefined') return;
    _delegationInitialized = true;

    document.addEventListener('click', function (e) {
      // 1. Connected pill clicked
      var pill = e.target.closest('.connected-pill, .card-related-pill, .card-related-chip');
      if (pill) {
        e.preventDefault();
        e.stopPropagation();
        var relId = pill.getAttribute('data-id');
        var r = (typeof getDetailReader === 'function') ? getDetailReader() : window.detailReader;
        if (r && relId) r.openLinked(relId);
        return;
      }

      // 2. Card action link clicked
      var openBtn = e.target.closest('.content-card-open, .work-card-open, .project-card-open, .home-work-open');
      if (openBtn) {
        e.preventDefault();
        e.stopPropagation();
        var btnId = openBtn.getAttribute('data-id');
        var r = (typeof getDetailReader === 'function') ? getDetailReader() : window.detailReader;
        if (r && btnId) r.openLinked(btnId);
        return;
      }

      // 3. Whole card clicked
      var card = e.target.closest('.content-card, .work-card, .project-card');
      if (card) {
        var tag = e.target.tagName.toLowerCase();
        if (tag === 'video' || tag === 'source' || tag === 'input' || tag === 'select' || tag === 'button') return;
        var cardId = card.getAttribute('data-id');
        if (!cardId) {
          var btn = card.querySelector('[data-id]');
          if (btn) cardId = btn.getAttribute('data-id');
        }
        var r = (typeof getDetailReader === 'function') ? getDetailReader() : window.detailReader;
        if (r && cardId) r.openLinked(cardId);
      }
    });
  };

  // Expose globally and initialize delegation immediately
  DetailReader.initGlobalCardDelegation();
  window.DetailReader = DetailReader;
})();
