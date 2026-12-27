// Fallbacks for a dock short of room, cumulative and in this order: fold/cap dock chrome and let
// tall prompt cards scroll, then lower the transcript floor before giving it up; the last level scrolls the dock.
export const NATIVE_CHAT_DOCK_FIT_LEVELS = [
  '',
  'queue',
  'queue composer',
  'queue composer card',
  'queue composer card history',
  'queue composer card history transcript',
  'queue composer card history transcript dock'
] as const

export const NATIVE_CHAT_DOCK_FIT_ATTRIBUTE = 'data-native-chat-dock-fit'
export const NATIVE_CHAT_DOCK_SCROLLS_ATTRIBUTE = 'data-native-chat-dock-scrolls'
const ROOT_SELECTOR = '[data-native-chat-root]'
const DOCK_SELECTOR = '[data-native-chat-dock]'
const TRANSCRIPT_SELECTOR = '[data-native-chat-dock-transcript]'
const PINNED_SELECTOR = '[data-native-chat-dock-pinned]'
const CLIP_SELECTOR = '[data-native-chat-dock-clip]'
const ANIMATING_SELECTOR = '[data-native-chat-dock-animating]'
const UNSQUEEZED_SELECTOR = '[data-native-chat-dock-unsqueezed]'
const FLOOR_SELECTOR = '[data-native-chat-dock-floor-lines]'
const FLOOR_ITEMS_SELECTOR = '[data-native-chat-dock-floor-items]'
const CONTENTS_SELECTOR = '[data-native-chat-dock-contents]'
const QUEUE_SELECTOR = '[data-native-chat-queue]'
const QUESTION_CARD_SELECTOR = '[data-native-chat-question-card]'
const COMPOSER_FIELD_SELECTOR = '[data-composer-field]'
/** The row of images a message carries, above its text box. */
const NATIVE_CHAT_COMPOSER_ATTACHMENTS_ATTRIBUTE = 'data-native-chat-composer-attachments'
const COMPOSER_ATTACHMENTS_SELECTOR = `[${NATIVE_CHAT_COMPOSER_ATTACHMENTS_ATTRIBUTE}]`
export const NATIVE_CHAT_DOCK_ITEM_SELECTOR = `:scope > :not(${CONTENTS_SELECTOR}), :scope > ${CONTENTS_SELECTOR}:not([hidden]) > *`
// The subagent portal can nest the question's wrapper under a boxless anchor.
const FIT_ITEM_SELECTOR = `${NATIVE_CHAT_DOCK_ITEM_SELECTOR}, :scope > .contents ${CONTENTS_SELECTOR}:not([hidden]) > *`
export const NATIVE_CHAT_DOCK_OBSERVED_SELECTOR =
  '[data-native-chat-dock-pinned], [data-native-chat-dock-content]'
export const NATIVE_CHAT_DOCK_INVALIDATE_EVENT = 'native-chat-dock-invalidate'
const SLACK = 0.5

export function nativeChatDockFitActive(element: Element): boolean {
  return Boolean(element.closest(ROOT_SELECTOR)?.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE))
}

/** Ask the dock to re-fit after a change no observed box shows (a folded list, a new step). */
export function invalidateNativeChatDockFit(element: Element): void {
  element
    .closest(ROOT_SELECTOR)
    ?.querySelector(DOCK_SELECTOR)
    ?.dispatchEvent(new Event(NATIVE_CHAT_DOCK_INVALIDATE_EVENT))
}

function dockItemOf(items: ReadonlySet<Element>, element: Element): Element | null {
  let item: Element | null = element
  while (item && !items.has(item)) {
    item = item.parentElement
  }
  return item
}

function isRendered(element: Element): boolean {
  return element.getClientRects().length > 0
}

function clipsPinnedContent(element: Element): boolean {
  const overflowY = getComputedStyle(element).overflowY
  return overflowY !== 'auto' && overflowY !== 'scroll'
}

/** Every in-flow item ends inside the dock, and no item was flexed down far enough to clip a pinned part. */
export function nativeChatDockFits(dock: HTMLElement, tokens: string): boolean {
  const allowCardScroll = tokens.includes('card')
  const box = dock.getBoundingClientRect()
  // A display:contents wrapper keeps a collapsed prompt mounted; the card itself owns the flex box.
  const items = new Set(dock.querySelectorAll(FIT_ITEM_SELECTOR))
  for (const item of items) {
    if (isRendered(item) && item.getBoundingClientRect().bottom > box.bottom + SLACK) {
      return false
    }
  }
  for (const pinned of Array.from(dock.querySelectorAll(PINNED_SELECTOR))) {
    if (!isRendered(pinned)) {
      continue
    }
    const clip = pinned.closest(CLIP_SELECTOR)
    if (
      allowCardScroll &&
      clip instanceof HTMLElement &&
      clip.clientHeight > 0 &&
      !clipsPinnedContent(clip)
    ) {
      continue
    }
    const rect = pinned.getBoundingClientRect()
    // Its own item, so a squeezed item (one the next item then overlaps) cannot pass for fitting.
    const bounds = [box]
    for (const outer of [dockItemOf(items, pinned), clip]) {
      if (outer) {
        bounds.push(outer.getBoundingClientRect())
      }
    }
    if (
      rect.top < Math.max(...bounds.map((bound) => bound.top)) - SLACK ||
      rect.bottom > Math.min(...bounds.map((bound) => bound.bottom)) + SLACK
    ) {
      return false
    }
  }
  // Before level "card", or while a clip stays overflow-hidden, overflowing content must step up.
  for (const clip of Array.from(dock.querySelectorAll<HTMLElement>(CLIP_SELECTOR))) {
    if (
      isRendered(clip) &&
      clip.scrollHeight > clip.clientHeight + 1 &&
      (!allowCardScroll || clipsPinnedContent(clip))
    ) {
      return false
    }
  }
  // A scroller with a line floor keeps that many lines in view, or all of a shorter text.
  for (const scroller of Array.from(dock.querySelectorAll<HTMLElement>(FLOOR_SELECTOR))) {
    if (!isRendered(scroller)) {
      continue
    }
    const lines = Number(scroller.dataset.nativeChatDockFloorLines)
    const style = getComputedStyle(scroller)
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom)
    const floor = lines * Number.parseFloat(style.lineHeight) + (padding || 0)
    if (scroller.clientHeight + SLACK < Math.min(scroller.scrollHeight, floor)) {
      return false
    }
    // A nested text scroller can meet its floor while the card scrollport is still too short.
    const clip = scroller.closest<HTMLElement>(CLIP_SELECTOR)
    if (clip) {
      const visibleHeight = clip.clientHeight + SLACK
      if (visibleHeight < floor && visibleHeight < clip.scrollHeight) {
        return false
      }
    }
  }
  // While the transcript has room to lend, a scrolling card keeps its first choices in view and is
  // no shorter than the transcript.
  if (!tokens.includes('history')) {
    // Its own box: a pane header or banner above it is not room it can lend.
    const transcript = dock.closest(ROOT_SELECTOR)?.querySelector(TRANSCRIPT_SELECTOR)
    const transcriptHeight = transcript?.getBoundingClientRect().height ?? 0
    for (const list of Array.from(dock.querySelectorAll<HTMLElement>(FLOOR_ITEMS_SELECTOR))) {
      const items = list.querySelectorAll('[data-native-chat-dock-content] > *')
      const last = items[Math.min(Number(list.dataset.nativeChatDockFloorItems), items.length) - 1]
      const clip = list.closest<HTMLElement>(CLIP_SELECTOR)
      if (!isRendered(list) || !last || !clip) {
        continue
      }
      const choices =
        last.getBoundingClientRect().bottom - clip.getBoundingClientRect().top + clip.scrollTop
      if (
        clip.clientHeight + SLACK <
        Math.min(clip.scrollHeight, Math.max(choices, transcriptHeight))
      ) {
        return false
      }
    }
  }
  // A shrinking body may not go below its parts' minimums until a fallback lets it scroll.
  for (const body of Array.from(dock.querySelectorAll(UNSQUEEZED_SELECTOR))) {
    if (
      isRendered(body) &&
      body.scrollHeight > body.clientHeight + 1 &&
      getComputedStyle(body).overflowY === 'visible'
    ) {
      return false
    }
  }
  return true
}

function setDockFitAttribute(root: HTMLElement, dock: HTMLElement, tokens: string): void {
  const current = root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
  if (current === tokens) {
    return
  }
  if (tokens) {
    root.setAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE, tokens)
  } else {
    root.removeAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)
  }
  // Keep the dock's own child-shrink flag synchronized during the probe loop so leaving level 5
  // lets shrinking direct children measure at levels 0..4 before React re-renders.
  if (tokens.split(' ').includes('dock')) {
    dock.setAttribute(NATIVE_CHAT_DOCK_SCROLLS_ATTRIBUTE, '')
  } else {
    dock.removeAttribute(NATIVE_CHAT_DOCK_SCROLLS_ATTRIBUTE)
  }
}

function hasVisibleMatch(dock: HTMLElement, selector: string): boolean {
  for (const element of Array.from(dock.querySelectorAll(selector))) {
    if (!element.closest('[hidden]')) {
      return true
    }
  }
  return false
}

const NATIVE_CHAT_DOCK_FIT_LEVEL_LIST: readonly string[] = NATIVE_CHAT_DOCK_FIT_LEVELS

export function currentNativeChatDockFitLevel(root: HTMLElement): number {
  const tokens = root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
  const level = NATIVE_CHAT_DOCK_FIT_LEVEL_LIST.indexOf(tokens)
  return level === -1 ? 0 : level
}

/**
 * Try each applicable level from `from` upward and keep the first that fits; the last level is
 * terminal and is not measured, since the dock then scrolls. Inapplicable intermediate levels are
 * skipped so panes without a queue, composer cap, or prompt clip avoid redundant reflows.
 */
export function runNativeChatDockFit(
  root: HTMLElement,
  dock: HTMLElement,
  from = 0
): number | null {
  if (dock.querySelector(ANIMATING_SELECTOR)) {
    return null
  }
  const dockBox = dock.getBoundingClientRect()
  if (dockBox.width === 0 && dockBox.height === 0) {
    return null
  }
  const last = NATIVE_CHAT_DOCK_FIT_LEVELS.length - 1
  let start = 0
  if (from > 0 && from <= last && from === currentNativeChatDockFitLevel(root)) {
    const tokens = NATIVE_CHAT_DOCK_FIT_LEVELS[from]!
    if (from === last || nativeChatDockFits(dock, tokens)) {
      return from
    }
    start = from + 1
  }
  const hasQueue = hasVisibleMatch(dock, QUEUE_SELECTOR)
  // The text box is capped beside a question card, or under a row of images: either way it gives
  // up lines before the transcript gives up its room.
  const hasComposerCap =
    hasVisibleMatch(dock, COMPOSER_FIELD_SELECTOR) &&
    (hasVisibleMatch(dock, QUESTION_CARD_SELECTOR) ||
      hasVisibleMatch(dock, COMPOSER_ATTACHMENTS_SELECTOR))
  const hasClip = hasVisibleMatch(dock, CLIP_SELECTOR)
  for (let level = start; level <= last; level++) {
    if (
      (level === 1 && !hasQueue) ||
      (level === 2 && !hasComposerCap) ||
      (level === 3 && !hasClip)
    ) {
      continue
    }
    const tokens = NATIVE_CHAT_DOCK_FIT_LEVELS[level]!
    setDockFitAttribute(root, dock, tokens)
    if (level === last || nativeChatDockFits(dock, tokens)) {
      return level
    }
  }
  return last
}
