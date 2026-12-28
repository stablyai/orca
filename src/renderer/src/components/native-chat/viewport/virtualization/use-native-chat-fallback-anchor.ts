import { useLayoutEffect, useRef, useState } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import {
  drawnLayoutRows,
  hasUnreportedJump,
  jumpToOffset,
  readerScrollOffset
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'

type DrawnRows = {
  keys: readonly string[]
  rows: readonly VirtualItem[]
}

/** How far the virtualizer's own anchoring moved its offset since the last commit. React can render a
 *  list more than once before committing it, and only the first of those moves it. */
export function createAnchorShift() {
  let shift = 0
  return {
    rendered: (before: number | null | undefined, after: number | null): void => {
      shift += (after ?? 0) - (before ?? after ?? 0)
    },
    commit: (): number => {
      const committed = shift
      shift = 0
      return committed
    }
  }
}

/**
 * Where to scroll when a list change dropped the virtualizer's anchor. It anchors only on the row at
 * the top of the viewport, by key, so folding that row away (a turn settling once its prompt loads)
 * leaves the offset on unrelated rows. Keep the next remaining row where the reader saw it; when it
 * was below the viewport, put the new row that opens it (the folded turn's prompt) at the top.
 */
export function fallbackAnchorOffset({
  previous,
  keys,
  measure,
  anchorShift,
  renderOffset,
  currentOffset,
  liveOffset,
  viewportHeight
}: {
  previous: DrawnRows
  keys: readonly string[]
  measure: () => readonly VirtualItem[]
  anchorShift: number
  /** The virtualizer's offset once it took this list, and with its rows measured. */
  renderOffset: number
  currentOffset: number
  /** Where the reader has really scrolled to by now. */
  liveOffset: number
  viewportHeight: number
}): number | null {
  // Resolving its anchor moved the virtualizer's offset, or left it on a row still listed. Dropped,
  // the offset is still in the old layout.
  const firstDrawn = previous.rows[0]
  if (!firstDrawn || anchorShift !== 0) {
    return null
  }
  const anchor = previous.rows.findLast((row) => row.start <= renderOffset) ?? firstDrawn
  if (keys.includes(String(anchor.key))) {
    return null
  }
  // The reader in the old layout: without what this commit's measurements added to both offsets.
  const readerOffset = renderOffset + liveOffset - currentOffset
  const readerRow = previous.rows.findLast((row) => row.start <= readerOffset) ?? firstDrawn
  const listed = new Set(keys)
  const readerIndex = previous.keys.indexOf(String(readerRow.key))
  const survivor = previous.keys.find((key, index) => index >= readerIndex && listed.has(key))
  if (survivor === undefined) {
    return null
  }
  const survivorIndex = keys.indexOf(survivor)
  const drawnStart = previous.rows.find((row) => String(row.key) === survivor)?.start
  const viewportOffset = drawnStart === undefined ? viewportHeight : drawnStart - readerOffset
  const measurements = measure()
  // Past the drawn rows nothing tells what the reader sees, so move them with the nearest one.
  if (
    viewportOffset < viewportHeight ||
    (drawnStart !== undefined && readerOffset < firstDrawn.start)
  ) {
    const item = measurements[survivorIndex]
    return item ? Math.max(0, item.start - viewportOffset) : null
  }
  const above = keys[survivorIndex - 1]
  const opensSurvivor = above !== undefined && !previous.keys.includes(above)
  const item = measurements[opensSurvivor ? survivorIndex - 1 : survivorIndex]
  // Already topping the viewport, as a row re-keyed in place does: leave the reader inside it.
  return item && !(item.start <= liveOffset && liveOffset < item.end) ? item.start : null
}

export function useNativeChatFallbackAnchor({
  itemKeys,
  scrollRef,
  virtualizer,
  offsetBeforeRender,
  isVisible,
  isAlignPending,
  endAlign
}: {
  itemKeys: readonly string[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
  offsetBeforeRender: number | null | undefined
  isVisible: boolean
  isAlignPending: () => boolean
  endAlign: () => void
}): void {
  const drawnRef = useRef<DrawnRows | null>(null)
  // Read after the virtualizer's render-time anchoring and before mounting rows compensate it.
  const renderOffset = virtualizer.scrollOffset
  const [listAnchorShift] = useState(createAnchorShift)
  listAnchorShift.rendered(offsetBeforeRender, renderOffset)
  useLayoutEffect(() => {
    const anchorShift = listAnchorShift.commit()
    const previous = drawnRef.current
    const container = scrollRef.current
    const currentOffset = virtualizer.scrollOffset
    // The virtualizer anchors only when the count or an edge key changes; skip jumps still settling.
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
      !hasUnreportedJump(virtualizer)
    ) {
      const target = fallbackAnchorOffset({
        previous,
        keys: itemKeys,
        measure: () => {
          // Materialize the new layout before reading its measurements.
          virtualizer.getTotalSize()
          return virtualizer.measurementsCache
        },
        anchorShift,
        renderOffset,
        currentOffset,
        liveOffset: readerScrollOffset(virtualizer),
        viewportHeight: container.clientHeight
      })
      if (target !== null) {
        endAlign()
        jumpToOffset(virtualizer, target)
      }
    }
    drawnRef.current = {
      keys: itemKeys,
      rows: drawnLayoutRows(virtualizer)
    }
  })
}
