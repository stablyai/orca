import { useContext, useEffect, type RefObject } from 'react'
import {
  NativeChatTranscriptScrollContext,
  type NativeChatToolRunScroll
} from '../../viewport/scroll/native-chat-transcript-scroll-context'

/** Shared per image block: a table's images resize it together, so its growth counts once. */
const partHeights = new WeakMap<Element, number>()

type BlockGrowth = { total: number; above: number }

/** Growth since the last look, and how much of it started above the view. */
function measureGrowth(block: Element, viewTop: number): BlockGrowth {
  // Rows of a table grow separately: one below the view's top edge must not move the view.
  const parts = block instanceof HTMLTableElement ? [...block.rows] : [block]
  const growth = { total: 0, above: 0 }
  for (const part of parts) {
    const { top, height } = part.getBoundingClientRect()
    const delta = height - (partHeights.get(part) ?? height)
    partHeights.set(part, height)
    if (top - growth.total < viewTop) {
      growth.above += delta
    }
    growth.total += delta
  }
  return growth
}

function growthInsideTopRow(block: Element): number {
  const row = block.closest('[data-native-chat-window] > [data-index]')
  const view = row?.closest('[data-native-chat-scroll]')
  if (!row || !view) {
    return 0
  }
  const viewTop = view.getBoundingClientRect().top
  const { total, above } = measureGrowth(block, viewTop)
  // The transcript itself holds the view for a row that was entirely above it.
  const rowReachedView = row.getBoundingClientRect().bottom - viewTop > Math.max(0, total)
  return rowReachedView ? above : 0
}

function holdScrollAcrossResizes(block: Element, scroll: NativeChatToolRunScroll): () => void {
  let measured = false
  const observer = new ResizeObserver(() => {
    const growth = growthInsideTopRow(block)
    if (measured && growth !== 0) {
      scroll.adjustToolRunScroll(growth)
    }
    measured = true
  })
  observer.observe(block)
  // The size the last image loads at is only observed in the next frame.
  return () => {
    requestAnimationFrame(() => requestAnimationFrame(() => observer.disconnect()))
  }
}

/** Keeps the text being read still while images above it, in the same row, first get their size. */
export function useFirstLoadScrollHold(
  imageRef: RefObject<HTMLElement | null>,
  sizing: boolean
): void {
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  useEffect(() => {
    const image = imageRef.current
    if (!sizing || !transcriptScroll || !image || typeof ResizeObserver === 'undefined') {
      return
    }
    return holdScrollAcrossResizes(image.closest('table') ?? image, transcriptScroll)
  }, [sizing, transcriptScroll, imageRef])
}
