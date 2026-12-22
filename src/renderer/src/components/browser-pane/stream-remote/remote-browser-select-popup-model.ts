import { z } from 'zod'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { readRemoteBrowserEvalJson } from './remote-browser-page-input-model'

// Why: a <select>'s option list is a browser widget outside the page's compositor surface, so
// the screencast never shows it. The pane draws the list itself from what the page reports.

const MAX_SELECT_POPUP_OPTIONS = 2_000
const MAX_SELECT_POPUP_LABEL_LENGTH = 500
const MAX_SELECT_POPUP_NAME_NODES = 256
const MAX_SELECT_POPUP_NAME_DEPTH = 32
// The read leaves the opened <select> here so the choice acts on that element, not on whatever has focus.
const OPENED_SELECT_KEY = `Symbol.for('orca.remote-browser-opened-select')`
// Page-side copy of sliceAtCodeUnitLimit: a cut through an emoji would leave a lone surrogate.
const CLIP_SELECT_LABEL = `
  const sliceSafe = (text, limit) => text.slice(0, limit - (text.length > limit && text.charCodeAt(limit - 1) >= 0xd800 && text.charCodeAt(limit - 1) <= 0xdbff ? 1 : 0));
  const clipLabel = (label) => sliceSafe(label, ${MAX_SELECT_POPUP_LABEL_LENGTH});`

// Computes the select's accessible name per AccName (aria-labelledby, aria-label, <label>, title),
// bounded in nodes/depth/chars and excluding the select's own <option> text when wrapped in <label>.
const READ_SELECT_ACCESSIBLE_NAME = `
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
        if (!node || depth > ${MAX_SELECT_POPUP_NAME_DEPTH} || visitedNodes >= ${MAX_SELECT_POPUP_NAME_NODES} || totalChars > maxChars) { return; }
        visitedNodes += 1;
        if (node.nodeType === 3) {
          const raw = node.nodeValue || '';
          const trimmed = raw.trimStart();
          const bounded = (trimmed.length < raw.length ? ' ' : '') + boundRaw(trimmed);
          const text = bounded.replace(/\\s+/g, ' ');
          push(text, trimmed.length > 0);
          return;
        }
        if (node.nodeType !== 1) { return; }
        if (node === select) {
          push(' ', false);
          return;
        }
        const tag = (node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') { return; }
        if (tag === 'BR') {
          push(' ', false);
          return;
        }
        let isBlock = false;
        if (!isRoot) {
          if (!rootHidden && (node.hidden || node.getAttribute('aria-hidden') === 'true')) { return; }
          const style = view.getComputedStyle(node);
          if (!rootHidden && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden')) { return; }
          isBlock = Boolean(style.display) && !style.display.startsWith('inline') && style.display !== 'contents';
        }
        if (isBlock) { push(' ', false); }
        const ariaLabel = normalize(node.getAttribute('aria-label') || '');
        if (ariaLabel) {
          push(' ' + ariaLabel + ' ', true);
        } else if (tag === 'IMG' || tag === 'AREA' || (tag === 'INPUT' && node.type === 'image')) {
          const alt = normalize(node.getAttribute('alt') || '');
          if (alt) { push(' ' + alt + ' ', true); }
        } else if (tag === 'TEXTAREA') {
          const val = normalize(node.value || '');
          if (val) { push(' ' + val + ' ', true); }
        } else if (tag === 'INPUT') {
          const inputType = (node.type || 'text').toLowerCase();
          const val = inputType === 'range'
            ? normalize(node.getAttribute('aria-valuetext') || node.getAttribute('aria-valuenow') || node.value || '')
            : (inputType === 'hidden' || inputType === 'password' || inputType === 'checkbox' || inputType === 'radio' || inputType === 'file' ? '' : normalize(node.value || ''));
          if (val) { push(' ' + val + ' ', true); }
        } else if (tag === 'SELECT') {
          const selected = node.selectedOptions && node.selectedOptions.length
            ? Array.from(node.selectedOptions).slice(0, 8).map((o) => normalize(o.label || o.textContent || '')).filter(Boolean).join(' ')
            : '';
          if (selected) { push(' ' + selected + ' ', true); }
        } else if (depth < ${MAX_SELECT_POPUP_NAME_DEPTH}) {
          const children = node.shadowRoot
            ? node.shadowRoot.childNodes
            : tag === 'SLOT' && typeof node.assignedNodes === 'function'
              ? node.assignedNodes({ flatten: true })
              : node.childNodes;
          for (let i = 0; i < children.length && visitedNodes < ${MAX_SELECT_POPUP_NAME_NODES} && totalChars <= maxChars; i++) {
            walk(children[i], depth + 1, false);
          }
        }
        if (isBlock) { push(' ', false); }
      };
      walk(rootNode, 0, true);
      const collected = normalize(parts.join(''));
      return collected || normalize(rootNode.getAttribute('title') || '');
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

// Walks to the focused element through shadow roots and same-origin frames, adding each frame's
// content offset so the rect is in top-level viewport CSS pixels.
const FIND_FOCUSED_SELECT = `
  let el = document.activeElement, offsetX = 0, offsetY = 0;
  for (let depth = 0; el && depth < 32; depth++) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName !== 'IFRAME' && el.tagName !== 'FRAME') { break; }
    let inner = null;
    try { inner = el.contentDocument; } catch { inner = null; }
    if (!inner || !inner.activeElement) { el = null; break; }
    const frameRect = el.getBoundingClientRect();
    const frameStyle = getComputedStyle(el);
    offsetX += frameRect.left + el.clientLeft + (parseFloat(frameStyle.paddingLeft) || 0);
    offsetY += frameRect.top + el.clientTop + (parseFloat(frameStyle.paddingTop) || 0);
    el = inner.activeElement;
  }
  const select = el && el.tagName === 'SELECT' ? el : null;`

// Sets nativeListOpen: the focused select's list is open in a host widget the frame cannot show.
// A customizable picker (::picker(select) set to base-select) draws in the page, so the frame shows it.
const FIND_NATIVE_OPEN_SELECT = `${FIND_FOCUSED_SELECT}
  let nativeListOpen = false;
  try {
    nativeListOpen = Boolean(select) && select.matches(':open') && getComputedStyle(select, '::picker(select)').appearance !== 'base-select';
  } catch { nativeListOpen = false; }`

/** Whether the press just made opened a native list; read-only, so it can run while the button is down. */
export const REMOTE_SELECT_LIST_OPENED_EXPRESSION = `(() => {${FIND_NATIVE_OPEN_SELECT}
  return JSON.stringify({ open: nativeListOpen, selectFocused: Boolean(select) });
})()`

const RemoteSelectListOpenedResult = z.object({ open: z.boolean(), selectFocused: z.boolean() })

export type RemoteSelectListOpened = z.infer<typeof RemoteSelectListOpenedResult>

export function readRemoteSelectListOpenedResult(result: unknown): RemoteSelectListOpened | null {
  const parsed = RemoteSelectListOpenedResult.safeParse(readRemoteBrowserEvalJson(result))
  return parsed.success ? parsed.data : null
}

/** Reads the open <select> list the last press or key opened, and closes the host's invisible copy. */
export const REMOTE_OPEN_SELECT_POPUP_EXPRESSION = `(() => {${FIND_NATIVE_OPEN_SELECT}${CLIP_SELECT_LABEL}${READ_SELECT_ACCESSIBLE_NAME}
  if (!nativeListOpen) { return JSON.stringify({ selectFocused: Boolean(select), popup: null }); }
  window[${OPENED_SELECT_KEY}] = new WeakRef(select);
  // Why: the host's list would stay open unseen and take a later click; blurring closes it.
  select.blur();
  select.focus({ preventScroll: true });
  const rect = select.getBoundingClientRect();
  let label = '';
  try { label = readSelectAccessibleName(select); } catch { label = ''; }
  const hiddenGroups = new Map();
  const isHiddenGroup = (group) => {
    if (!hiddenGroups.has(group)) { hiddenGroups.set(group, group.hidden || getComputedStyle(group).display === 'none'); }
    return hiddenGroups.get(group);
  };
  const options = Array.from(select.options).slice(0, ${MAX_SELECT_POPUP_OPTIONS}).map((option) => {
    const group = option.parentElement && option.parentElement.tagName === 'OPTGROUP' ? option.parentElement : null;
    return {
      label: clipLabel(option.label),
      disabled: option.disabled || Boolean(group && group.disabled),
      hidden: option.hidden || getComputedStyle(option).display === 'none' || Boolean(group && isHiddenGroup(group)),
      group: group ? clipLabel(group.label) : null
    };
  });
  return JSON.stringify({
    selectFocused: true,
    popup: {
      rect: { x: offsetX + rect.left, y: offsetY + rect.top, width: rect.width, height: rect.height },
      ...(label ? { label } : {}),
      selectedIndex: select.selectedIndex,
      optionCount: select.options.length,
      options
    }
  });
})()`

/** Picks an option the way the native list does: input then change, only when the value moves. */
export function buildRemoteSelectOptionChoiceExpression(choice: {
  index: number
  optionCount: number
  label: string
}): string {
  return `(() => {${CLIP_SELECT_LABEL}
  const opened = window[${OPENED_SELECT_KEY}];
  const select = opened ? opened.deref() : null;
  const option = select ? select.options[${JSON.stringify(choice.index)}] : null;
  const group = option && option.parentElement && option.parentElement.tagName === 'OPTGROUP' ? option.parentElement : null;
  // The page changed the select while the picker was open; choosing could hit the wrong option.
  if (!option || !select.isConnected || select.disabled || select.options.length !== ${JSON.stringify(choice.optionCount)} || option.disabled || (group && group.disabled) || clipLabel(option.label) !== ${JSON.stringify(choice.label)}) {
    return 'stale';
  }
  if (select.selectedIndex === option.index) { return 'unchanged'; }
  select.selectedIndex = option.index;
  select.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return 'chosen';
})()`
}

const RemoteSelectPopupResult = z.object({
  rect: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number()
  }),
  label: z
    .string()
    .transform(
      (value) =>
        sliceAtCodeUnitLimit(value.trim(), MAX_SELECT_POPUP_LABEL_LENGTH).trim() || undefined
    )
    .optional()
    .catch(undefined),
  selectedIndex: z.number().int(),
  optionCount: z.number().int().nonnegative(),
  options: z.array(
    z.object({
      label: z.string(),
      disabled: z.boolean(),
      hidden: z.boolean(),
      group: z.string().nullable()
    })
  )
})

export type RemoteSelectPopup = z.infer<typeof RemoteSelectPopupResult>

const RemoteSelectPopupRead = z.object({
  selectFocused: z.boolean(),
  popup: RemoteSelectPopupResult.nullable()
})

export function readRemoteSelectPopupResult(
  result: unknown
): z.infer<typeof RemoteSelectPopupRead> | null {
  const parsed = RemoteSelectPopupRead.safeParse(readRemoteBrowserEvalJson(result))
  return parsed.success ? parsed.data : null
}

export type RemoteSelectPopupGroup = {
  label: string | null
  options: { index: number; label: string; disabled: boolean }[]
}

/** Runs of options under one <optgroup>, in page order; hidden options are not listed, as natively. */
export function groupRemoteSelectPopupOptions(
  options: RemoteSelectPopup['options']
): RemoteSelectPopupGroup[] {
  const groups: RemoteSelectPopupGroup[] = []
  options.forEach((option, index) => {
    if (option.hidden) {
      return
    }
    const last = groups.at(-1)
    const entry = { index, label: option.label, disabled: option.disabled }
    if (last && last.label === option.group) {
      last.options.push(entry)
    } else {
      groups.push({ label: option.group, options: [entry] })
    }
  })
  return groups
}
