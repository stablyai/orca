import { useContext, useEffect, type RefObject } from 'react'
import {
  NativeChatTranscriptScrollContext,
  type NativeChatToolRunScroll
} from '../../viewport/scroll/native-chat-transcript-scroll-context'

/** Shared per image block: a table's images resize it together, so its growth counts once. */
const blockHeights = new WeakMap<Element, number>()

function growthInsideTopRow(block: Element, height: number, previous: number): number {
  const delta = height - previous
  const row = block.closest('[data-native-chat-window] > [data-index]')
  const view = row?.closest('[data-native-chat-scroll]')
  if (delta === 0 || !row || !view) {
    return 0
  }
  const { top } = view.getBoundingClientRect()
  // The transcript itself holds the view for a row that was entirely above it.
  const rowReachedView = row.getBoundingClientRect().bottom - top > Math.max(0, delta)
  return rowReachedView && block.getBoundingClientRect().top < top ? delta : 0
}

function holdScrollAcrossResizes(block: Element, scroll: NativeChatToolRunScroll): () => void {
  let measured = false
  const observer = new ResizeObserver(() => {
    const { height } = block.getBoundingClientRect()
    const previous = (measured ? blockHeights.get(block) : undefined) ?? height
    measured = true
    blockHeights.set(block, height)
    const growth = growthInsideTopRow(block, height, previous)
    if (growth !== 0) {
      scroll.adjustToolRunScroll(growth)
    }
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
