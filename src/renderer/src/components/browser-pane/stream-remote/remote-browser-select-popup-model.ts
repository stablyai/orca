import { z } from 'zod'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'
import {
  readRemoteBrowserEvalJson,
  type RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'

// Why: a <select>'s option list is a browser widget outside the page's compositor surface, so
// the screencast never shows it. The pane draws the list itself from what the page reports.

const MAX_SELECT_POPUP_OPTIONS = 2_000
const MAX_SELECT_POPUP_LABEL_LENGTH = 500
// The read leaves the opened <select> here so the choice acts on that element, not on whatever has focus.
const OPENED_SELECT_KEY = `Symbol.for('orca.remote-browser-opened-select')`
// Page-side copy of sliceAtCodeUnitLimit: a cut through an emoji would leave a lone surrogate.
const CLIP_SELECT_LABEL = `
  const clipLabel = (label) => label.slice(0, ${MAX_SELECT_POPUP_LABEL_LENGTH} - (label.length > ${MAX_SELECT_POPUP_LABEL_LENGTH} && label.charCodeAt(${MAX_SELECT_POPUP_LABEL_LENGTH - 1}) >= 0xd800 && label.charCodeAt(${MAX_SELECT_POPUP_LABEL_LENGTH - 1}) <= 0xdbff ? 1 : 0));`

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
export const REMOTE_OPEN_SELECT_POPUP_EXPRESSION = `(() => {${FIND_NATIVE_OPEN_SELECT}${CLIP_SELECT_LABEL}
  if (!nativeListOpen) { return JSON.stringify({ selectFocused: Boolean(select), popup: null }); }
  window[${OPENED_SELECT_KEY}] = new WeakRef(select);
  // Why: the host's list would stay open unseen and take a later click; blurring closes it.
  select.blur();
  select.focus({ preventScroll: true });
  const root = select.getRootNode ? select.getRootNode() : document;
  const textOf = (el) => (el && el.textContent ? el.textContent : '');
  const byId = (id) => (root && root.getElementById ? root.getElementById(id) : document.getElementById(id));
  const labelledBy = (select.getAttribute('aria-labelledby') || '').trim();
  const referenced = labelledBy ? labelledBy.split(/\\s+/).map((id) => textOf(byId(id))).join(' ') : '';
  const labels = select.labels ? Array.from(select.labels).map(textOf).join(' ') : '';
  const name = (referenced || select.getAttribute('aria-label') || labels || select.getAttribute('title') || '').trim();
  const rect = select.getBoundingClientRect();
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
      label: clipLabel(name),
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
  selectedIndex: z.number().int(),
  optionCount: z.number().int().nonnegative(),
  label: z.string(),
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

export type RemoteBrowserPress = {
  target: RemoteBrowserRuntimeTarget
  pageId: string
  operationToken: RemoteBrowserOperationToken
}

export type RemoteSelectPopupState = RemoteSelectPopup &
  RemoteBrowserPress & {
    clientRect: { left: number; top: number; width: number; height: number }
  }

// Script can move focus unseen (a dialog, a reload, an agent), so "not a select" holds only briefly.
const NOT_SELECT_TRUSTED_MS = 2_000

/** Whether the page's focused element was a select when last read, so keys typed in a text field cost no read. */
export class RemotePageSelectFocus {
  private known: { page: string; selectFocused: boolean; at: number } | null = null
  private epoch = 0

  /** A press, Tab or Escape may have moved focus; reads already in flight no longer count. */
  forget(): void {
    this.epoch += 1
    this.known = null
  }

  currentEpoch(): number {
    return this.epoch
  }

  note(page: string, epoch: number, selectFocused: boolean): void {
    if (epoch === this.epoch) {
      this.known = { page, selectFocused, at: performance.now() }
    }
  }

  /** Steady typing in a text field reads at most once per trust window. */
  ruledOut(page: string): boolean {
    const known = this.known
    return Boolean(
      known &&
      !known.selectFocused &&
      known.page === page &&
      performance.now() - known.at < NOT_SELECT_TRUSTED_MS
    )
  }
}
