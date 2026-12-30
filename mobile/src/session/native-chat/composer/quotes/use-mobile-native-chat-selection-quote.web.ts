import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import { readNativeChatQuotableSelection } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { clampRangeTo } from '../../../../../../src/shared/native-chat/input/quotes/selection-edge-walker'
import type { TextSelectionRange } from '../../transcript/message-actions/mobile-native-chat-message-quote'

// Read only when the selection changes, not per render: the text depends on layout, and the tab's
// own mount can squeeze the transcript to zero height, which blanks it and unmounts the tab again.
let quote: string | null = null
let subscriberCount = 0
const selectionListeners = new Set<() => void>()
const INITIAL_SCROLL_EDGE_PADDING = 16

function subscribe(onChange: () => void): () => void {
  const update = () => {
    quote = readQuote()
    onChange()
  }
  subscriberCount += 1
  update()
  document.addEventListener('selectionchange', update)
  return () => {
    document.removeEventListener('selectionchange', update)
    subscriberCount -= 1
    // Unwatched selection changes never reach the cache, so a later mount must not render it.
    if (subscriberCount === 0) {
      quote = null
    }
  }
}

const readQuote = (): string | null => readNativeChatQuotableSelection(document.body)?.text ?? null

/** The agent-reply passage the page's selection holds, as desktop's Add to chat reads it; null otherwise. */
export function useMobileNativeChatSelectionQuote(): string | null {
  return useSyncExternalStore(subscribe, () => quote)
}

/** What is selected inside `body`'s plain text. It reads only that text: a dragged handle fires this
 *  constantly, and the quotable reader above scans the whole page. */
export function useMobileNativeChatSelectedTextIn(body: RefObject<unknown>): string | null {
  return useSyncExternalStore(subscribeToSelection, () => selectedTextInElement(body.current))
}

function subscribeToSelection(onChange: () => void): () => void {
  selectionListeners.add(onChange)
  document.addEventListener('selectionchange', onChange)
  return () => {
    selectionListeners.delete(onChange)
    document.removeEventListener('selectionchange', onChange)
  }
}

function notifySelectionListeners(): void {
  for (const listener of selectionListeners) {
    listener()
  }
}

export function selectedTextInElement(body: unknown): string | null {
  const selection = document.getSelection()
  if (!(body instanceof Element) || !selection || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  // Handles can run past the text; only what is inside it was meant.
  return range.intersectsNode(body) ? clampRangeTo(range, body).toString().trim() || null : null
}

/** Programmatically selects UTF-16 character offsets [start, end) inside `body` so handles start on one paragraph. */
export function selectTextRangeInElement(body: unknown, range: TextSelectionRange): boolean {
  if (!(body instanceof Element)) {
    return false
  }
  const doc = body.ownerDocument
  const selection = doc.getSelection()
  if (!selection) {
    return false
  }
  const low = Math.max(0, Math.min(range.start, range.end))
  const high = Math.max(0, Math.max(range.start, range.end))
  if (low >= high) {
    return false
  }
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let offset = 0
  let startNode: Text | null = null
  let startOffset = 0
  let endNode: Text | null = null
  let endOffset = 0
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (!(current instanceof Text)) {
      continue
    }
    const len = current.data.length
    if (!startNode && low < offset + len) {
      startNode = current
      startOffset = Math.max(0, low - offset)
    }
    if (high <= offset + len) {
      endNode = current
      endOffset = Math.max(0, high - offset)
      break
    }
    offset += len
  }
  if (!startNode || !endNode) {
    return false
  }
  const domRange = doc.createRange()
  domRange.setStart(startNode, startOffset)
  domRange.setEnd(endNode, endOffset)
  if (domRange.collapsed) {
    return false
  }
  selection.removeAllRanges()
  selection.addRange(domRange)
  notifySelectionListeners()
  return true
}

function findScrollableAncestor(body: Element): Element | null {
  const view = body.ownerDocument.defaultView
  for (let cursor = body.parentElement; cursor; cursor = cursor.parentElement) {
    if (cursor.scrollHeight <= cursor.clientHeight + 1) {
      continue
    }
    const overflowY = view?.getComputedStyle(cursor).overflowY ?? ''
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return cursor
    }
  }
  return null
}

type ScrollIntoViewResult = 'scrolled' | 'visible' | 'unready'

function tryScrollSelectedRangeIntoView(body: unknown): ScrollIntoViewResult {
  if (!(body instanceof Element)) {
    return 'unready'
  }
  const selection = body.ownerDocument.getSelection()
  if (!selection || selection.rangeCount === 0) {
    return 'unready'
  }
  const domRange = selection.getRangeAt(0)
  if (!domRange.intersectsNode(body)) {
    return 'unready'
  }
  const scroller = findScrollableAncestor(body)
  if (!scroller) {
    return 'unready'
  }
  const scrollerRect = scroller.getBoundingClientRect()
  const rangeRect = domRange.getBoundingClientRect()
  if (scrollerRect.height <= 0 || (rangeRect.height === 0 && rangeRect.width === 0)) {
    return 'unready'
  }
  if (rangeRect.top >= scrollerRect.top && rangeRect.bottom <= scrollerRect.bottom) {
    return 'visible'
  }
  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const rawNextTop =
    rangeRect.top < scrollerRect.top ||
    rangeRect.height + INITIAL_SCROLL_EDGE_PADDING * 2 > scrollerRect.height
      ? scroller.scrollTop + (rangeRect.top - scrollerRect.top) - INITIAL_SCROLL_EDGE_PADDING
      : scroller.scrollTop + (rangeRect.bottom - scrollerRect.bottom) + INITIAL_SCROLL_EDGE_PADDING
  const nextTop = Math.min(maxScrollTop, Math.max(0, Math.round(rawNextTop)))
  if (nextTop === scroller.scrollTop) {
    return 'visible'
  }
  scroller.scrollTop = nextTop
  return 'scrolled'
}

/** Scrolls the nearest scrollable ancestor once so an off-screen initial selection is visible; leaves visible ranges untouched. */
export function scrollSelectedRangeIntoView(body: unknown): boolean {
  return tryScrollSelectedRangeIntoView(body) === 'scrolled'
}

/** Applies an initial paragraph selection once when Select text opens and scrolls an off-screen range into view. */
export function useMobileNativeChatInitialTextSelection(
  body: RefObject<unknown>,
  range: TextSelectionRange | null
): void {
  useEffect(() => {
    if (!range) {
      return
    }
    const element = body.current
    if (!selectTextRangeInElement(element, range)) {
      return
    }
    // Wait a frame only if modal layout has not settled yet, and never scroll more than once per open.
    if (tryScrollSelectedRangeIntoView(element) !== 'unready') {
      return
    }
    const frame = requestAnimationFrame(() => {
      tryScrollSelectedRangeIntoView(body.current)
    })
    return () => cancelAnimationFrame(frame)
  }, [body, range])
}
