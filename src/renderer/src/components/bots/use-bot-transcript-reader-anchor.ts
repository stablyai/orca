import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE } from './items/use-bot-item-activity-window'

type Anchor = { node: Element; offset: number }

const BINARY_SEARCH_THRESHOLD = 16

/** Finds the first child whose bottom extends past `edge`, using binary search on large vertical lists. */
function firstBelowEdge(
  children: HTMLCollection,
  edge: number
): { index: number; rect: DOMRect } | null {
  const len = children.length
  if (len === 0) {
    return null
  }
  if (len >= BINARY_SEARCH_THRESHOLD) {
    const firstRect = children[0]!.getBoundingClientRect()
    if (firstRect.bottom > edge) {
      return { index: 0, rect: firstRect }
    }
    const lastRect = children[len - 1]!.getBoundingClientRect()
    if (firstRect.bottom <= lastRect.bottom) {
      if (lastRect.bottom <= edge) {
        return null
      }
      let lo = 1
      let hi = len - 1
      let bestRect = lastRect
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        const rect = children[mid]!.getBoundingClientRect()
        if (rect.bottom > edge) {
          hi = mid
          bestRect = rect
        } else {
          lo = mid + 1
        }
      }
      return { index: lo, rect: bestRect }
    }
  }
  for (let i = 0; i < len; i++) {
    const rect = children[i]!.getBoundingClientRect()
    if (rect.bottom > edge) {
      return { index: i, rect }
    }
  }
  return null
}

/** The first visible row below any sticky header, preferring stable activity slots over transient leaves. */
function topRow(
  scroller: HTMLElement,
  content: HTMLElement,
  scrollerRect: DOMRect
): { node: Element; top: number } {
  const paddingTop = Math.max(0, Number.parseFloat(scroller.style.scrollPaddingTop) || 0)
  const edge = scrollerRect.top + paddingTop
  let node: Element = content
  let nodeTop: number | null = null
  for (;;) {
    const found = firstBelowEdge(node.children, edge)
    if (!found) {
      return { node, top: nodeTop ?? node.getBoundingClientRect().top }
    }
    const next = node.children[found.index]!
    if (next.hasAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE)) {
      if (found.rect.top >= edge) {
        return { node: next, top: found.rect.top }
      }
      // Prefer the next visible sibling so growth inside a card straddling the header is compensated.
      const after = node.children[found.index + 1]
      if (after) {
        const afterRect = after.getBoundingClientRect()
        if (afterRect.top < scrollerRect.bottom) {
          return { node: after, top: afterRect.top }
        }
      }
      return { node: next, top: found.rect.top }
    }
    if (found.rect.top >= edge || next.children.length === 0) {
      return { node: next, top: found.rect.top }
    }
    node = next
    nodeTop = found.rect.top
  }
}

/** Where a node sits in the scroller's content: a scroll leaves it, a layout change above moves it. */
function contentOffset(scroller: HTMLElement, node: Element, scrollerTop: number): number {
  return node.getBoundingClientRect().top - scrollerTop + scroller.scrollTop
}

/** Keeps a reader who left the end on the row they were reading while content above it changes
 * (earlier activity loads, an image or card grows): the scroller opts out of browser anchoring. */
export function useBotTranscriptReaderAnchor({
  scrollRef,
  contentRef,
  followingEnd,
  scrollTo,
  enabled = true
}: {
  scrollRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  followingEnd: () => boolean
  scrollTo: (offset: number) => void
  enabled?: boolean
}): () => void {
  const anchor = useRef<Anchor | null>(null)
  // A layout change can land in the same frame as a scroll event, so both hold the anchor before
  // taking a new one.
  const hold = useCallback(() => {
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!enabled || !scroller || !content || scroller.clientHeight === 0) {
      anchor.current = null
      return
    }
    const scrollerRect = scroller.getBoundingClientRect()
    const held = anchor.current
    if (held && held.node.isConnected && !followingEnd()) {
      const moved = contentOffset(scroller, held.node, scrollerRect.top) - held.offset
      if (Math.abs(moved) > 0.5) {
        scrollTo(scroller.scrollTop + moved)
      }
    }
    const picked = topRow(scroller, content, scrollerRect)
    anchor.current = {
      node: picked.node,
      offset: picked.top - scrollerRect.top + scroller.scrollTop
    }
  }, [contentRef, enabled, followingEnd, scrollRef, scrollTo])
  useEffect(() => {
    if (!enabled) {
      anchor.current = null
      return
    }
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!scroller || !content || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(hold)
    observer.observe(content)
    return () => observer.disconnect()
  }, [contentRef, enabled, hold, scrollRef])
  return hold
}
