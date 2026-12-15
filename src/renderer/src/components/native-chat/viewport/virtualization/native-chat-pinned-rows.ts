import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'

export type NativeChatWindowRange = {
  startIndex: number
  endIndex: number
  overscan: number
  count: number
}

export type NativeChatPinnedRowsInput = {
  count: number
  /** Mount reveal targets before their cards expand and report scroll positions. */
  revealIndex?: number | null
  /** Keep the New marker mounted so it can reveal itself and detect reader replies. */
  newRowsMarkerIndex?: number | null
}

/** Pin the live tail for aria-live announcements and measured-height accuracy during streaming. */
export function nativeChatPinnedRowIndexes({
  count,
  revealIndex,
  newRowsMarkerIndex
}: NativeChatPinnedRowsInput): ReadonlySet<number> {
  const pinned = new Set<number>()
  if (count <= 0) {
    return pinned
  }
  pinned.add(count - 1)
  for (const index of [revealIndex, newRowsMarkerIndex]) {
    if (index != null && index >= 0 && index < count) {
      pinned.add(index)
    }
  }
  return pinned
}

export function nativeChatTranscriptRange(
  range: NativeChatWindowRange,
  pinned: ReadonlySet<number>
): number[] {
  const first = Math.max(range.startIndex - range.overscan, 0)
  const last = Math.min(range.endIndex + range.overscan, range.count - 1)
  const indexes = new Set<number>()
  for (let index = first; index <= last; index += 1) {
    indexes.add(index)
  }
  for (const index of pinned) {
    if (index >= 0 && index < range.count) {
      indexes.add(index)
    }
  }
  return Array.from(indexes).sort((left, right) => left - right)
}

export function nativeChatRowsToMount(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  pinned: ReadonlySet<number>,
  firstAtEnd?: number
): VirtualItem[] {
  const items = virtualizer.getVirtualItems()
  const lastItem = items.at(-1)
  const { range, scrollRect, measurementsCache, elementsCache } = virtualizer
  if (!range || !scrollRect?.height || !lastItem) {
    return items
  }

  // Six long replies can span dozens of screens. Preload up to two viewports on either side.
  const first = measurementsCache[firstAtEnd ?? range.startIndex]
  const last =
    firstAtEnd === undefined ? measurementsCache[range.endIndex] : measurementsCache.at(-1)
  if (!first || !last) {
    return items
  }
  const buffer = scrollRect.height * 2
  const top = first.start - buffer
  const bottom = last.end + buffer
  if (items[0].end >= top && lastItem.start <= bottom) {
    return items
  }

  // Let mounted rows keep their usual lifetime so scrolling preserves focus and selection.
  return items.filter(
    (item) =>
      (item.end >= top && item.start <= bottom) ||
      pinned.has(item.index) ||
      elementsCache.has(item.key)
  )
}
