import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { isBotTranscriptRevealing } from './bot-transcript-reveal'

type Anchor = { node: Element; top: number; height: number }

/** The first row the viewport's top edge crosses or sits above, descending into partly hidden rows. */
function topRow(scroller: HTMLElement, content: HTMLElement): Element {
  const edge = scroller.getBoundingClientRect().top
  let node: Element = content
  for (;;) {
    const next = [...node.children].find((child) => child.getBoundingClientRect().bottom > edge)
    if (!next) {
      return node
    }
    if (next.getBoundingClientRect().top >= edge || next.children.length === 0) {
      return next
    }
    node = next
  }
}

/** Keeps a reader who left the end on the row they were reading while content above it changes
 * (earlier activity loads, an image or card grows): the scroller opts out of browser anchoring. */
export function useBotTranscriptReaderAnchor({
  scrollRef,
  contentRef,
  readerAtEnd,
  scrollTo,
  enabled = true
}: {
  scrollRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  readerAtEnd: () => boolean
  scrollTo: (offset: number) => void
  enabled?: boolean
}): () => void {
  const anchor = useRef<Anchor | null>(null)
  const record = useCallback(() => {
    if (!enabled) {
      anchor.current = null
      return
    }
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!scroller || !content || scroller.clientHeight === 0) {
      anchor.current = null
      return
    }
    // Scroll can run before ResizeObserver. Account for a resized row before replacing the anchor.
    const height = content.offsetHeight
    const held = anchor.current
    const rowTop = (row: Element) => row.getBoundingClientRect().top + scroller.scrollTop
    if (
      held &&
      held.height !== height &&
      held.node.isConnected &&
      !readerAtEnd() &&
      !isBotTranscriptRevealing(scroller)
    ) {
      const moved = rowTop(held.node) - held.top
      if (moved !== 0) {
        scrollTo(scroller.scrollTop + moved)
      }
    }
    const node = topRow(scroller, content)
    anchor.current = { node, top: rowTop(node), height }
  }, [contentRef, enabled, readerAtEnd, scrollRef, scrollTo])
  useEffect(() => {
    if (!enabled) {
      return
    }
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!scroller || !content || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(record)
    observer.observe(content)
    return () => observer.disconnect()
  }, [contentRef, enabled, record, scrollRef])
  return record
}
