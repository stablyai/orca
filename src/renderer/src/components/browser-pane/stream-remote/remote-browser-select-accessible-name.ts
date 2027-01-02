export const MAX_SELECT_POPUP_LABEL_LENGTH = 500
const MAX_SELECT_POPUP_NAME_NODES = 256
const MAX_SELECT_POPUP_NAME_DEPTH = 32

// Page-side copy of sliceAtExactCodeUnitLimit: a cut through an emoji would leave a lone surrogate.
export const CLIP_SELECT_LABEL = `
  const sliceSafe = (text, limit) => text.slice(0, limit - (text.length > limit && text.charCodeAt(limit - 1) >= 0xd800 && text.charCodeAt(limit - 1) <= 0xdbff ? 1 : 0));
  const clipLabel = (label) => sliceSafe(label, ${MAX_SELECT_POPUP_LABEL_LENGTH});`

// Computes the select's accessible name per AccName (aria-labelledby, aria-label, <label>, title),
// bounded in nodes/depth/chars and excluding the select's own <option> text when wrapped in <label>.
export const READ_SELECT_ACCESSIBLE_NAME = `
  const readSelectAccessibleName = (select) => {
    const maxRaw = ${MAX_SELECT_POPUP_LABEL_LENGTH} * 8;
    const boundRaw = (value) => (value.length > maxRaw ? sliceSafe(value, maxRaw) : value);
    const normalize = (value) => boundRaw(value.trimStart()).replace(/\\s+/g, ' ').trim();
    const view = (select.ownerDocument && select.ownerDocument.defaultView) || window;
    const isHidden = (node) => {
      if (node.hidden || node.getAttribute('aria-hidden') === 'true') { return true; }
      const style = view.getComputedStyle(node);
      return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden';
    };
    const maxChars = ${MAX_SELECT_POPUP_LABEL_LENGTH} * 2;
    let visitedNodes = 0;
    let totalChars = 0;
    const hasHiddenAncestor = (node) => {
      for (let cur = node.parentElement, depth = 0; cur && depth < ${MAX_SELECT_POPUP_NAME_DEPTH} && visitedNodes < ${MAX_SELECT_POPUP_NAME_NODES}; cur = cur.parentElement, depth++) {
        visitedNodes += 1;
        const style = view.getComputedStyle(cur);
        if (cur.hidden || style.display === 'none' || style.contentVisibility === 'hidden') { return true; }
      }
      return false;
    };
    const readNodeText = (rootNode, allowHiddenRoot) => {
      if (!rootNode || rootNode.nodeType !== 1) { return ''; }
      const rootHidden = isHidden(rootNode);
      if (!allowHiddenRoot && (rootHidden || hasHiddenAncestor(rootNode))) { return ''; }
      const parts = [];
      const push = (text, countChars) => {
        if (!text) { return; }
        parts.push(text);
        if (countChars) { totalChars += text.length; }
      };
      const walk = (node, depth, isRoot) => {
        if (!node) { return true; }
        if (depth > ${MAX_SELECT_POPUP_NAME_DEPTH} || visitedNodes >= ${MAX_SELECT_POPUP_NAME_NODES} || totalChars > maxChars) { return false; }
        visitedNodes += 1;
        if (node.nodeType === 3) {
          const raw = node.nodeValue || '';
          const trimmed = raw.trimStart();
          const bounded = (trimmed.length < raw.length ? ' ' : '') + boundRaw(trimmed);
          const text = bounded.replace(/\\s+/g, ' ');
          push(text, trimmed.length > 0);
          return true;
        }
        if (node.nodeType !== 1) { return true; }
        if (node === select) {
          push(' ', false);
          return true;
        }
        const tag = (node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') { return true; }
        if (tag === 'BR') {
          push(' ', false);
          return true;
        }
        let isBlock = false;
        if (!isRoot) {
          if (!rootHidden && (node.hidden || node.getAttribute('aria-hidden') === 'true')) { return true; }
          const style = view.getComputedStyle(node);
          if (!rootHidden && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden')) { return true; }
          isBlock = Boolean(style.display) && !style.display.startsWith('inline') && style.display !== 'contents';
        }
        if (isBlock) { push(' ', false); }
        const beforeChars = totalChars;
        const inputType = tag === 'INPUT' ? (node.type || 'text').toLowerCase() : '';
        const isButtonInput = tag === 'INPUT' && (inputType === 'button' || inputType === 'submit' || inputType === 'reset');
        const isSkippedInput =
          tag === 'INPUT' &&
          (inputType === 'hidden' || inputType === 'password' || inputType === 'checkbox' || inputType === 'radio' || inputType === 'file');
        const isEmbeddedValueInput = tag === 'INPUT' && inputType !== 'image' && !isButtonInput && !isSkippedInput;
        const isEmbeddedControl = tag === 'TEXTAREA' || tag === 'SELECT' || isEmbeddedValueInput;
        const ariaLabel = !isRoot && isEmbeddedControl ? '' : normalize(node.getAttribute('aria-label') || '');
        let walkedChildrenComplete = true;
        if (ariaLabel) {
          push(' ' + ariaLabel + ' ', true);
        } else if (tag === 'IMG' || tag === 'AREA' || (tag === 'INPUT' && inputType === 'image')) {
          const alt = normalize(node.getAttribute('alt') || '');
          if (alt) { push(' ' + alt + ' ', true); }
        } else if (tag === 'TEXTAREA' || isButtonInput) {
          const val = normalize(node.value || '');
          if (val) { push(' ' + val + ' ', true); }
        } else if (isEmbeddedValueInput) {
          const val = inputType === 'range' || inputType === 'number'
            ? normalize(node.getAttribute('aria-valuetext') || '') || normalize(node.getAttribute('aria-valuenow') || '') || normalize(node.value || '')
            : normalize(node.value || '');
          if (val) { push(' ' + val + ' ', true); }
        } else if (tag === 'SELECT') {
          const selected = node.selectedOptions && node.selectedOptions.length
            ? Array.from(node.selectedOptions).slice(0, 8).map((o) => normalize(o.label || o.textContent || '')).filter(Boolean).join(' ')
            : '';
          if (selected) { push(' ' + selected + ' ', true); }
        } else if (tag !== 'INPUT') {
          const children = node.shadowRoot
            ? node.shadowRoot.childNodes
            : tag === 'SLOT' && typeof node.assignedNodes === 'function'
              ? node.assignedNodes({ flatten: true })
              : node.childNodes;
          if (children.length && depth >= ${MAX_SELECT_POPUP_NAME_DEPTH}) {
            walkedChildrenComplete = false;
          } else {
            for (let i = 0; i < children.length; i++) {
              if (visitedNodes >= ${MAX_SELECT_POPUP_NAME_NODES} || totalChars > maxChars) {
                walkedChildrenComplete = false;
                break;
              }
              if (!walk(children[i], depth + 1, false)) { walkedChildrenComplete = false; }
            }
          }
        }
        if (walkedChildrenComplete && totalChars === beforeChars && (isRoot || (!isEmbeddedControl && !isSkippedInput))) {
          const title = normalize(node.getAttribute('title') || '');
          if (title) { push(' ' + title + ' ', true); }
        }
        if (isBlock) { push(' ', false); }
        return walkedChildrenComplete;
      };
      walk(rootNode, 0, true);
      return normalize(parts.join(''));
    };
    const readLabels = () => {
      if (!select.labels || !select.labels.length) { return ''; }
      const labelParts = [];
      for (const labelEl of select.labels) {
        if (visitedNodes >= ${MAX_SELECT_POPUP_NAME_NODES} || totalChars > maxChars) { break; }
        visitedNodes += 1;
        const part = readNodeText(labelEl, false);
        if (part) { labelParts.push(part); }
      }
      return normalize(labelParts.join(' '));
    };
    const root = typeof select.getRootNode === 'function' ? select.getRootNode() : select.ownerDocument;
    const byId = (id) => (root && typeof root.getElementById === 'function' ? root.getElementById(id) : null);
    const labelledByAttr = normalize(select.getAttribute('aria-labelledby') || '');
    const labelledByEls = Array.isArray(select.ariaLabelledByElements) && select.ariaLabelledByElements.length
      ? select.ariaLabelledByElements
      : (labelledByAttr ? labelledByAttr.split(' ').slice(0, ${MAX_SELECT_POPUP_NAME_NODES}).map(byId) : null);
    if (labelledByEls) {
      visitedNodes = 0;
      totalChars = 0;
      const labelledParts = [];
      for (const target of labelledByEls) {
        if (visitedNodes >= ${MAX_SELECT_POPUP_NAME_NODES} || totalChars > maxChars) { break; }
        visitedNodes += 1;
        if (!target || target.nodeType !== 1) { continue; }
        let part = '';
        if (target === select) {
          part = normalize(select.getAttribute('aria-label') || '') || readLabels();
          totalChars += part.length;
        } else {
          part = readNodeText(target, true);
        }
        if (part) { labelledParts.push(part); }
      }
      const fromLabelledBy = normalize(labelledParts.join(' '));
      if (fromLabelledBy) { return clipLabel(fromLabelledBy).trim(); }
    }
    const fromAriaLabel = normalize(select.getAttribute('aria-label') || '');
    if (fromAriaLabel) { return clipLabel(fromAriaLabel).trim(); }
    visitedNodes = 0;
    totalChars = 0;
    const fromLabels = readLabels();
    if (fromLabels) { return clipLabel(fromLabels).trim(); }
    const fromTitle = normalize(select.getAttribute('title') || '');
    return fromTitle ? clipLabel(fromTitle).trim() : '';
  };`
