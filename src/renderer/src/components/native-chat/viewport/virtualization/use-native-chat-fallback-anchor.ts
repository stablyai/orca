import { useLayoutEffect, useRef } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { UNSEEN_SCROLL_PX } from './use-native-chat-scroll-margin'
import { nativeChatReadableViewportHeight } from '../scroll/use-native-chat-viewport-inset'

type DrawnRows = {
  keys: readonly string[]
  rows: readonly { key: string; start: number }[]
  offset: number | null
}

/**
 * Where to scroll when a list change dropped the virtualizer's anchor. It anchors only on the row at
 * the top of the viewport, by key, so folding that row away (a turn settling once its prompt loads)
 * leaves the offset on unrelated rows. Keep the next remaining row where the reader saw it; when it
 * was below the viewport, put the new row that opens it (the folded turn's prompt) at the top.
 */
function fallbackAnchorOffset(
  previous: DrawnRows,
  keys: readonly string[],
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  renderOffset: number,
  currentOffset: number,
  viewportHeight: number
): number | null {
  // The row topping the last drawn viewport is the virtualizer's anchor; still listed, it resolved.
  // Dropped, the render-time offset is still in the old layout and inside that row, unless a scroll
  // crossed a row since the last commit.
  const drawnOffset = previous.offset
  const top =
    drawnOffset === null ? undefined : previous.rows.findLast((row) => row.start <= drawnOffset)
  if (
    !top ||
    keys.includes(top.key) ||
    top !== previous.rows.findLast((row) => row.start <= renderOffset)
  ) {
    return null
  }
  const listed = new Set(keys)
  const topIndex = previous.keys.indexOf(top.key)
  const survivor = previous.keys.find((key, index) => index > topIndex && listed.has(key))
  if (survivor === undefined) {
    return null
  }
  const survivorIndex = keys.indexOf(survivor)
  const drawnStart = previous.rows.find((row) => row.key === survivor)?.start
  const viewportOffset = drawnStart === undefined ? viewportHeight : drawnStart - renderOffset
  // Materialize the new layout before reading its measurements.
  virtualizer.getTotalSize()
  if (viewportOffset < viewportHeight) {
    const item = virtualizer.measurementsCache[survivorIndex]
    return item ? Math.max(0, item.start - viewportOffset) : null
  }
  const above = keys[survivorIndex - 1]
  const opensSurvivor = above !== undefined && !previous.keys.includes(above)
  const item = virtualizer.measurementsCache[opensSurvivor ? survivorIndex - 1 : survivorIndex]
  // Already topping the viewport, as a row re-keyed in place does: leave the reader inside it.
  return item && !(item.start <= currentOffset && currentOffset < item.end) ? item.start : null
}

export function useNativeChatFallbackAnchor({
  itemKeys,
  scrollRef,
  virtualizer,
  isVisible,
  isAlignPending,
  endAlign
}: {
  itemKeys: readonly string[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
  isVisible: boolean
  isAlignPending: () => boolean
  endAlign: () => void
}): void {
  const drawnRef = useRef<DrawnRows | null>(null)
  // Read after the virtualizer's render-time anchoring and before mounting rows compensate it.
  const renderOffset = virtualizer.scrollOffset
  useLayoutEffect(() => {
    const previous = drawnRef.current
    const container = scrollRef.current
    const currentOffset = virtualizer.scrollOffset
    // The virtualizer anchors only when the count or an edge key changes; skip jumps still
    // settling and scroll writes it has yet to hear of.
    if (
      previous &&
      (previous.keys.length !== itemKeys.length ||
        previous.keys[0] !== itemKeys[0] ||
        previous.keys.at(-1) !== itemKeys.at(-1)) &&
      isVisible &&
      container &&
      renderOffset !== null &&
      currentOffset !== null &&
      container.clientHeight > 0 &&
      !isAlignPending() &&
      Math.abs(container.scrollTop - currentOffset) <= UNSEEN_SCROLL_PX
    ) {
      const viewportHeight = nativeChatReadableViewportHeight(container)
      if (viewportHeight <= 0) {
        drawnRef.current = {
          keys: itemKeys,
          rows: virtualizer
            .getVirtualItems()
            .map((item) => ({ key: String(item.key), start: item.start })),
          offset: virtualizer.scrollOffset
        }
        return
      }
      const target = fallbackAnchorOffset(
        previous,
        itemKeys,
        virtualizer,
        renderOffset,
        currentOffset,
        viewportHeight
      )
      if (target !== null) {
        endAlign()
        virtualizer.scrollToOffset(target)
      }
    }
    drawnRef.current = {
      keys: itemKeys,
      rows: virtualizer
        .getVirtualItems()
        .map((item) => ({ key: String(item.key), start: item.start })),
      offset: virtualizer.scrollOffset
    }
  })
}
