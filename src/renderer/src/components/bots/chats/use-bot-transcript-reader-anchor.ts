import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE } from '../items/activity/use-bot-item-activity-window'

type AnchorPoint = { node: Element; offset: number; scrollTop: number }
type Anchor = AnchorPoint & { fallback?: AnchorPoint }
type TopRowPick = { node: Element; top: number; fallback?: { node: Element; top: number } }

const BINARY_SEARCH_THRESHOLD = 16

/** Visual-to-layout Y scale when an ancestor transforms the scroller (e.g. popover zoom-in). */
function scrollerScale(scroller: HTMLElement, scrollerRect: DOMRect): number {
  const scale = scroller.offsetHeight > 0 ? scrollerRect.height / scroller.offsetHeight : 1
  return scale > 0 ? scale : 1
}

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
  scrollerRect: DOMRect,
  scale: number
): TopRowPick {
  const paddingTop = Math.max(0, Number.parseFloat(scroller.style.scrollPaddingTop) || 0)
  const edge = scrollerRect.top + paddingTop * scale
  let node: Element = content
  let nodeTop: number | null = null
  let fallback: { node: Element; top: number } | undefined
  for (;;) {
    const found = firstBelowEdge(node.children, edge)
    if (!found) {
      return { node, top: nodeTop ?? node.getBoundingClientRect().top, fallback }
    }
    const next = node.children[found.index]!
    if (next.hasAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE)) {
      if (found.rect.top >= edge || next.children.length === 0) {
        return { node: next, top: found.rect.top }
      }
      // Straddling slot: descend for inner growth while keeping the slot as fallback if a leaf disconnects.
      fallback = { node: next, top: found.rect.top }
      node = next
      nodeTop = found.rect.top
      continue
    }
    if (found.rect.top >= edge || next.children.length === 0) {
      return { node: next, top: found.rect.top, fallback }
    }
    node = next
    nodeTop = found.rect.top
  }
}

/** Converts a viewport Y coordinate to scroller content coordinates in layout px. */
function offsetFromTop(
  top: number,
  scrollerRect: DOMRect,
  scrollTop: number,
  scale: number
): number {
  return (top - scrollerRect.top) / scale + scrollTop
}

function isRendered(node: Element): boolean {
  return node.isConnected && node.getClientRects().length > 0
}

/** Returns the held anchor if still rendered, otherwise its enclosing slot fallback. */
function liveAnchor(held: Anchor | null): AnchorPoint | null {
  if (!held) {
    return null
  }
  if (isRendered(held.node)) {
    return held
  }
  return held.fallback && isRendered(held.fallback.node) ? held.fallback : null
}

/** Where a node sits in the scroller's content: a scroll leaves it, a layout change above moves it. */
function contentOffset(
  scroller: HTMLElement,
  node: Element,
  scrollerRect: DOMRect,
  scale: number
): number {
  return offsetFromTop(node.getBoundingClientRect().top, scrollerRect, scroller.scrollTop, scale)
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
  const hold = useCallback(
    (source: 'scroll' | 'resize') => {
      const scroller = scrollRef.current
      const content = contentRef.current
      if (!enabled || !scroller || !content || scroller.clientHeight === 0) {
        anchor.current = null
        return
      }
      const scrollerRect = scroller.getBoundingClientRect()
      const scale = scrollerScale(scroller, scrollerRect)
      const target = liveAnchor(anchor.current)
      if (target && !followingEnd()) {
        const moved = contentOffset(scroller, target.node, scrollerRect, scale) - target.offset
        if (Math.abs(moved) > 0.5) {
          let nextScrollTop: number
          if (source === 'resize') {
            nextScrollTop = target.scrollTop + moved
          } else {
            const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
            const clamped =
              moved < 0 && scroller.scrollTop >= maxScrollTop - 1 && target.scrollTop > maxScrollTop
                ? target.scrollTop - maxScrollTop
                : 0
            nextScrollTop = scroller.scrollTop + moved + clamped
          }
          nextScrollTop = Math.max(0, nextScrollTop)
          if (Math.abs(nextScrollTop - scroller.scrollTop) > 0.5) {
            scrollTo(nextScrollTop)
          }
        }
      }
      const picked = topRow(scroller, content, scrollerRect, scale)
      const currentScrollTop = scroller.scrollTop
      anchor.current = {
        node: picked.node,
        offset: offsetFromTop(picked.top, scrollerRect, currentScrollTop, scale),
        scrollTop: currentScrollTop,
        fallback:
          picked.fallback && picked.fallback.node !== picked.node
            ? {
                node: picked.fallback.node,
                offset: offsetFromTop(picked.fallback.top, scrollerRect, currentScrollTop, scale),
                scrollTop: currentScrollTop
              }
            : undefined
      }
    },
    [contentRef, enabled, followingEnd, scrollRef, scrollTo]
  )
  const holdOnScroll = useCallback(() => hold('scroll'), [hold])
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
    const observer = new ResizeObserver(() => hold('resize'))
    observer.observe(content)
    return () => observer.disconnect()
  }, [contentRef, enabled, hold, scrollRef])
  return holdOnScroll
}
