import { useCallback, useEffect, useRef, type RefObject } from 'react'

type Anchor = { node: Element; top: number }
type ChildHit = { node: Element; rect: DOMRect }

const LINEAR_SCAN_LIMIT = 8

function isUnrenderedRect(rect: DOMRect): boolean {
  return rect.top === 0 && rect.bottom === 0 && rect.width === 0 && rect.height === 0
}

// Binary search vertically stacked rows to keep scroll-tick layout reads O(log N); small containers scan linearly so flex/grid layouts stay exact.
function firstVisibleChild(children: HTMLCollection, edge: number): ChildHit | null {
  const length = children.length
  if (length === 0) {
    return null
  }
  if (length <= LINEAR_SCAN_LIMIT) {
    for (let i = 0; i < length; i++) {
      const child = children[i]!
      const rect = child.getBoundingClientRect()
      if (!isUnrenderedRect(rect) && rect.bottom > edge) {
        return { node: child, rect }
      }
    }
    return null
  }
  let lo = 0
  let hi = length
  let best: ChildHit | null = null
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    let probe = mid
    let child = children[probe]!
    let rect = child.getBoundingClientRect()
    // `empty:hidden` (`display: none`) rows report an all-zero rect; step past them without breaking monotonicity.
    while (isUnrenderedRect(rect) && probe + 1 < hi) {
      probe += 1
      child = children[probe]!
      rect = child.getBoundingClientRect()
    }
    if (isUnrenderedRect(rect)) {
      hi = mid
    } else if (rect.bottom > edge) {
      best = { node: child, rect }
      hi = mid
    } else {
      lo = probe + 1
    }
  }
  return best
}

/** The first row the viewport's top edge crosses or sits above, descending into partly hidden rows. */
function topRow(scroller: HTMLElement, content: HTMLElement): Anchor {
  const edge = scroller.getBoundingClientRect().top
  let current: Anchor | null = null
  let node: Element = content
  for (;;) {
    const next = firstVisibleChild(node.children, edge)
    if (!next) {
      return current ?? { node, top: node.getBoundingClientRect().top }
    }
    if (next.rect.top >= edge || next.node.children.length === 0) {
      return { node: next.node, top: next.rect.top }
    }
    current = { node: next.node, top: next.rect.top }
    node = next.node
  }
}

/** Keeps a reader who left the end on the row they were reading while content above it changes
 * (earlier activity loads, an image or card grows): the scroller opts out of browser anchoring. */
export function useBotTranscriptReaderAnchor({
  scrollRef,
  contentRef,
  readerAtEnd,
  scrollTo
}: {
  scrollRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  readerAtEnd: () => boolean
  scrollTo: (offset: number) => void
}): () => void {
  const anchor = useRef<Anchor | null>(null)
  const record = useCallback(() => {
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!scroller || !content || scroller.clientHeight === 0) {
      anchor.current = null
      return
    }
    anchor.current = topRow(scroller, content)
  }, [contentRef, scrollRef])
  useEffect(() => {
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!scroller || !content || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => {
      const held = anchor.current
      if (held && held.node.isConnected && !readerAtEnd()) {
        const moved = held.node.getBoundingClientRect().top - held.top
        if (moved !== 0) {
          scrollTo(scroller.scrollTop + moved)
        }
      }
      record()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [contentRef, readerAtEnd, record, scrollRef, scrollTo])
  return record
}
