// Browser-side DOM fallback probe for clickable href-less <a> and icon-only nested-table menu items.
export const SNAPSHOT_DOM_FALLBACK_PROBE_SCRIPT = `(scopeSelector, maxItems, maxLabelChars, maxSelectorChars, maxDepth) => {
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'tab', 'option', 'checkbox', 'radio', 'switch', 'treeitem'
  ]);
  const NATIVE_INTERACTIVE = 'a[href], button, input, select, textarea, summary';
  const NATIVE_INTERACTIVE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
  const NAV_CONTAINER = 'nav, menu, [role="navigation"], [role="menu"], [role="menubar"], [role="tablist"], li table';
  const LAYOUT_WRAPPER_TAGS = new Set(['TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'DIV', 'SPAN']);
  const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const LABEL_ATTRS = ['aria-label', 'title', 'data-tooltip', 'data-title', 'data-original-title', 'data-label'];
  const SAFE_IDENT = /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/;
  const MAX_WALKED_ELEMENTS = 1500;
  const MAX_OVERFLOW_COUNT = 50;
  const MAX_SELECTOR_DEPTH = 12;
  const MAX_SIBLING_SCAN = 200;
  const MAX_LABEL_NODES = 80;
  const MAX_SELECTOR_CHECKS = 120;

  let root = document.body || document.documentElement;
  let scoped = false;
  if (typeof scopeSelector === 'string' && scopeSelector.length > 0) {
    try {
      const matched = document.querySelector(scopeSelector);
      if (!matched) return { items: [], overflowCount: 0 };
      root = matched;
      scoped = true;
    } catch {
      return { items: [], overflowCount: 0 };
    }
  }
  if (!root) return { items: [], overflowCount: 0 };

  const normalizeText = (raw, limit) => {
    if (typeof raw !== 'string') return '';
    // Cap input scan so huge text nodes stay strictly O(1).
    const cap = Math.min(raw.length, limit ? limit * 4 : 512);
    let out = '';
    for (let i = 0; i < cap; i += 1) {
      const code = raw.charCodeAt(i);
      out += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
    }
    const collapsed = out.replace(/\\s+/g, ' ').trim();
    if (!limit || collapsed.length <= limit) return collapsed;
    return collapsed.slice(0, limit) + '…';
  };

  const hasExplicitFocusableTabIndex = (el) => {
    const raw = el.getAttribute('tabindex');
    if (raw === null) return false;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0;
  };

  const isStyleVisible = (el, style) => {
    if (
      el.closest('[inert], [aria-hidden="true"], [hidden]') ||
      style.display === 'none' ||
      style.visibility !== 'visible' ||
      style.pointerEvents === 'none' ||
      parseFloat(style.opacity) === 0
    ) {
      return false;
    }
    for (let cur = el.parentElement, d = 0; cur && d < 8; cur = cur.parentElement, d += 1) {
      if (parseFloat(window.getComputedStyle(cur).opacity) === 0) return false;
    }
    return true;
  };

  const hasVisibleBox = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width >= 4 && rect.height >= 4;
  };

  const isNodeHidden = (el) => {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    const s = window.getComputedStyle(el);
    return s.display === 'none' || s.visibility !== 'visible' || parseFloat(s.opacity) === 0;
  };

  // Bounded subtree scan (at most MAX_LABEL_NODES): gathers visible text, hidden text, and accessible attributes without calling innerText.
  const inspectBoundedSubtree = (node) => {
    let imgAlt = '', svgTitle = '', attrLabel = '', visibleChars = 0, hiddenChars = 0, visited = 0;
    const visibleParts = [], hiddenParts = [];
    const walk = (current, ancestorHidden) => {
      for (let child = current.firstChild; child && visited < MAX_LABEL_NODES; child = child.nextSibling) {
        visited += 1;
        if (child.nodeType === 3) {
          const text = normalizeText(child.nodeValue || '');
          if (!text) continue;
          if (ancestorHidden) {
            if (hiddenChars <= maxLabelChars * 2) { hiddenParts.push(text); hiddenChars += text.length + 1; }
          } else if (visibleChars <= maxLabelChars * 2) {
            visibleParts.push(text); visibleChars += text.length + 1;
          }
          continue;
        }
        if (child.nodeType !== 1 || SKIP_TEXT_TAGS.has(child.tagName)) continue;
        const local = child.localName || child.tagName.toLowerCase();
        if (local === 'title' && (current.localName || current.tagName.toLowerCase()) === 'svg') {
          if (!svgTitle) svgTitle = normalizeText(child.textContent, maxLabelChars);
          continue;
        }
        if (!imgAlt && local === 'img') {
          imgAlt = normalizeText(child.getAttribute('alt'), maxLabelChars);
        }
        if (!attrLabel) {
          attrLabel = normalizeText(child.getAttribute('aria-label') || child.getAttribute('title'), maxLabelChars);
        }
        walk(child, ancestorHidden || isNodeHidden(child));
      }
    };
    walk(node, false);
    const visibleText = normalizeText(visibleParts.join(' '), maxLabelChars);
    const fallbackLabel = visibleText || imgAlt || svgTitle || attrLabel || normalizeText(hiddenParts.join(' '), maxLabelChars);
    return { visibleText, fallbackLabel };
  };

  const readOwnAttributeLabel = (el) => {
    for (const attr of LABEL_ATTRS) {
      const value = normalizeText(el.getAttribute(attr), maxLabelChars);
      if (value) return value;
    }
    return '';
  };

  const readElementLabel = (el, subtree) => {
    const attr = readOwnAttributeLabel(el);
    if (attr) return attr;
    return (subtree || inspectBoundedSubtree(el)).fallbackLabel;
  };

  // Memoized O(1)-amortized bounded subtree scan: never materializes querySelectorAll over huge containers.
  const containerEligibilityCache = new WeakMap();
  const hasNativeInteractiveBounded = (node) => {
    let visited = 0;
    const w = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (++visited > MAX_LABEL_NODES) return true;
      if (NATIVE_INTERACTIVE_TAGS.has(n.tagName) || (n.tagName === 'A' && n.hasAttribute('href'))) return true;
    }
    return false;
  };
  const isSingleFallbackAnchorContainer = (container) => {
    if (containerEligibilityCache.has(container)) return containerEligibilityCache.get(container);
    let anchorCount = 0, visited = 0, eligible = true;
    const w = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (++visited > MAX_LABEL_NODES) { eligible = false; break; }
      const tag = n.tagName;
      if (NATIVE_INTERACTIVE_TAGS.has(tag)) { eligible = false; break; }
      if (tag === 'A' && (n.hasAttribute('href') || ++anchorCount > 1)) { eligible = false; break; }
    }
    containerEligibilityCache.set(container, eligible);
    return eligible;
  };

  const resolveLabel = (el, allowContainerFallback, subtree) => {
    const own = readElementLabel(el, subtree);
    if (own || !allowContainerFallback) return own;
    // Try nearest <tr>, then [role=listitem|menuitem], then enclosing <li> so a role on <tr> never hides a multi-row <li> label.
    const seen = new Set([el]);
    for (const container of [el.closest('tr'), el.closest('[role="listitem"], [role="menuitem"]'), el.closest('li')]) {
      if (!container || seen.has(container)) continue;
      seen.add(container);
      if ((scoped && !root.contains(container)) || !isSingleFallbackAnchorContainer(container)) continue;
      const label = readElementLabel(container);
      if (label) return label;
    }
    return '';
  };

  // Memoize non-unique selectors and cap total querySelectorAll calls so identical deep subtrees never blow the probe budget.
  const failedSelectors = new Set();
  let selectorChecks = 0;
  const matchesUniquely = (selector, el) => {
    if (!selector || selector.startsWith('--') || selector.length > maxSelectorChars) return false;
    if (failedSelectors.has(selector) || selectorChecks >= MAX_SELECTOR_CHECKS) return false;
    selectorChecks += 1;
    try {
      const hits = document.querySelectorAll(selector);
      if (hits.length !== 1) { failedSelectors.add(selector); return false; }
      return hits[0] === el;
    } catch { failedSelectors.add(selector); return false; }
  };

  // Strictly bounded sibling walk: O(min(index, MAX_SIBLING_SCAN)), never O(totalSiblings).
  const nthSegment = (node) => {
    const tag = node.tagName, lower = tag.toLowerCase();
    let index = 1, steps = 0;
    for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (++steps > MAX_SIBLING_SCAN) return null;
      if (prev.tagName === tag) index += 1;
    }
    if (index > 1) return lower + ':nth-of-type(' + index + ')';
    for (let next = node.nextElementSibling, n = 0; next; next = next.nextElementSibling) {
      if (++n > MAX_SIBLING_SCAN || next.tagName === tag) return lower + ':nth-of-type(1)';
    }
    return lower;
  };

  const buildSelector = (el) => {
    if (el.id && SAFE_IDENT.test(el.id) && matchesUniquely('#' + el.id, el)) return '#' + el.id;
    const segments = [];
    let current = el, landmark = null;
    for (let depth = 0; depth < MAX_SELECTOR_DEPTH && current && current.nodeType === 1; depth += 1) {
      if (current === document.documentElement) break;
      const tag = current.tagName.toLowerCase();
      if (current.id && SAFE_IDENT.test(current.id)) {
        const candidate = segments.length > 0 ? '#' + current.id + ' > ' + segments.join(' > ') : '#' + current.id;
        if (matchesUniquely(candidate, el)) return candidate;
      }
      const seg = nthSegment(current);
      if (!seg) return null;
      segments.unshift(seg);
      if (!landmark && (tag === 'ul' || tag === 'ol' || tag === 'nav' || tag === 'aside' || tag === 'main') && current.classList.length > 0) {
        const cls = Array.from(current.classList).find((c) => SAFE_IDENT.test(c));
        if (cls) landmark = tag + '.' + cls + (segments.length > 1 ? ' > ' + segments.slice(1).join(' > ') : '');
      }
      if (tag === 'body') break;
      current = current.parentElement;
    }
    if (landmark && matchesUniquely(landmark, el)) return landmark;
    const full = segments.join(' > ');
    return matchesUniquely(full, el) ? full : null;
  };

  const depthLimit = typeof maxDepth === 'number' && maxDepth > 0 ? maxDepth : 0;
  const semanticDepth = (el) => {
    let depth = 0;
    for (let cur = el; cur && cur !== root; cur = cur.parentElement) {
      if (!(LAYOUT_WRAPPER_TAGS.has(cur.tagName) && !cur.hasAttribute('role'))) depth += 1;
    }
    return depth;
  };

  const anchors = [], containers = [];
  const considerNode = (el) => {
    const tag = el.tagName;
    if (tag === 'A' && !el.hasAttribute('href')) {
      if (depthLimit === 0 || semanticDepth(el) <= depthLimit) anchors.push(el);
    } else if (tag === 'LI' || (tag === 'TR' && el.closest('nav, [role="navigation"], [role="menu"]'))) {
      if (depthLimit === 0 || semanticDepth(el) <= depthLimit) containers.push(el);
    }
  };

  considerNode(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let walked = 0, next = walker.nextNode(); next && walked < MAX_WALKED_ELEMENTS; walked += 1, next = walker.nextNode()) {
    considerNode(next);
  }

  const items = [], coveredContainers = new Set();
  let overflowCount = 0;
  const record = (el, label, kind) => {
    if (items.length >= maxItems) { if (overflowCount < MAX_OVERFLOW_COUNT) overflowCount += 1; return true; }
    const selector = buildSelector(el);
    if (!selector) return false;
    items.push({ label, selector, kind });
    return true;
  };

  for (const anchor of anchors) {
    if (overflowCount >= MAX_OVERFLOW_COUNT) break;
    if (INTERACTIVE_ROLES.has((anchor.getAttribute('role') || '').trim().toLowerCase())) continue;
    if (anchor.closest(NATIVE_INTERACTIVE) || hasNativeInteractiveBounded(anchor)) continue;
    const style = window.getComputedStyle(anchor);
    if (!isStyleVisible(anchor, style)) continue;
    const explicitlyClickable = style.cursor === 'pointer' || anchor.hasAttribute('onclick') || hasExplicitFocusableTabIndex(anchor);
    const inNav = Boolean(anchor.closest(NAV_CONTAINER));
    const inNestedTableMenu = Boolean(anchor.closest('li table') || (anchor.closest('li') && anchor.querySelector('table')));
    if ((!explicitlyClickable && !inNav && !inNestedTableMenu) || !hasVisibleBox(anchor)) continue;
    const subtree = inspectBoundedSubtree(anchor);
    const label = resolveLabel(anchor, true, subtree);
    if (!explicitlyClickable && subtree.visibleText.length > 0 && !inNestedTableMenu) continue;
    if (!label && !explicitlyClickable) continue;
    if (record(anchor, label, 'anchor')) {
      const tr = anchor.closest('tr'), li = anchor.closest('li');
      if (tr) coveredContainers.add(tr);
      if (li) coveredContainers.add(li);
    }
  }

  for (const item of containers) {
    if (overflowCount >= MAX_OVERFLOW_COUNT) break;
    if (coveredContainers.has(item)) continue;
    if (INTERACTIVE_ROLES.has((item.getAttribute('role') || '').trim().toLowerCase())) continue;
    if (hasNativeInteractiveBounded(item)) continue;
    const style = window.getComputedStyle(item);
    if (!isStyleVisible(item, style)) continue;
    if (!(style.cursor === 'pointer' || item.hasAttribute('onclick') || hasExplicitFocusableTabIndex(item))) continue;
    if (!hasVisibleBox(item)) continue;
    const subtree = inspectBoundedSubtree(item);
    if (subtree.visibleText.length > 0) continue;
    const label = resolveLabel(item, false, subtree);
    if (label) record(item, label, 'container');
  }

  return { items, overflowCount };
}`
