import type { VirtualizedScrollAnchor } from './useVirtualizedScrollAnchor'

export type ScrollAnchorItemRect = Pick<DOMRectReadOnly, 'top' | 'bottom' | 'height'> & {
  isSticky?: boolean
}

type AnchorOffsetOptions = {
  /** Keep the real offset of a first row that starts below the viewport top, under other content. */
  allowNegativeOffset?: boolean
}

type VirtualScrollItem = {
  end: number
  index: number
  start: number
}

export function findVirtualizedDomScrollAnchor<TItemElement extends Element>({
  allowNegativeOffset = false,
  getItemElementKey,
  getItemElementRect,
  itemElementSelector,
  rowIndexByKey,
  scrollElement
}: AnchorOffsetOptions & {
  getItemElementKey: (element: TItemElement) => string | null
  getItemElementRect?: (element: TItemElement) => ScrollAnchorItemRect
  itemElementSelector: string
  rowIndexByKey: ReadonlyMap<string, number>
  scrollElement: Element
}): NonNullable<VirtualizedScrollAnchor> | null {
  const scrollRect = scrollElement.getBoundingClientRect()
  type DomAnchorItem = { key: string; rect: ScrollAnchorItemRect }
  const visibleItems: DomAnchorItem[] = []
  const stickyFallbacks: DomAnchorItem[] = []
  const intersectsViewport = (rect: ScrollAnchorItemRect): boolean =>
    rect.height > 0 && rect.bottom > scrollRect.top && rect.top < scrollRect.bottom
  for (const element of scrollElement.querySelectorAll<TItemElement>(itemElementSelector)) {
    const key = getItemElementKey(element)
    if (!key || !rowIndexByKey.has(key) || !element.isConnected) {
      continue
    }
    const rect: ScrollAnchorItemRect =
      getItemElementRect?.(element) ?? element.getBoundingClientRect()
    if (intersectsViewport(rect)) {
      visibleItems.push({ key, rect })
    } else if (rect.isSticky && intersectsViewport(element.getBoundingClientRect())) {
      stickyFallbacks.push({ key, rect })
    }
  }
  visibleItems.sort((a, b) => a.rect.top - b.rect.top)
  // The nearest pinned heading can survive a collapse that removes every visible workspace.
  stickyFallbacks.sort((a, b) => b.rect.top - a.rect.top)

  const [firstVisible] = visibleItems
  if (!firstVisible) {
    return null
  }

  return {
    fallbackKeys: [...visibleItems.slice(1), ...stickyFallbacks].map((item) => item.key),
    fallbackOffsets: visibleItems.slice(1).map((item) => scrollRect.top - item.rect.top),
    key: firstVisible.key,
    offset: Math.min(
      firstVisible.rect.height,
      Math.max(allowNegativeOffset ? -Infinity : 0, scrollRect.top - firstVisible.rect.top)
    ),
    scrollTop: scrollElement.scrollTop
  }
}

/** The same view held by another row that is in it; the rows above that one come next, nearest first. */
export function anchorToVisibleRow(
  anchor: NonNullable<VirtualizedScrollAnchor>,
  key: string | null
): NonNullable<VirtualizedScrollAnchor> {
  const { fallbackKeys = [], fallbackOffsets = [] } = anchor
  const position = key === null ? -1 : fallbackKeys.indexOf(key)
  const offset = fallbackOffsets[position]
  return key === null || offset === undefined
    ? anchor
    : {
        fallbackKeys: [anchor.key, ...fallbackKeys.slice(0, position)].toReversed(),
        fallbackOffsets: [anchor.offset, ...fallbackOffsets.slice(0, position)].toReversed(),
        key,
        offset,
        scrollTop: anchor.scrollTop
      }
}

export function getVirtualizedScrollAnchorForOffset<TRow>({
  allowNegativeOffset = false,
  getRowKey,
  rows,
  scrollTop,
  virtualItems
}: AnchorOffsetOptions & {
  getRowKey: (row: TRow) => string
  rows: readonly TRow[]
  scrollTop: number
  virtualItems: readonly VirtualScrollItem[]
}): VirtualizedScrollAnchor {
  const firstVisible = virtualItems.find((item) => item.end > scrollTop)
  const row = firstVisible ? rows[firstVisible.index] : undefined
  if (!firstVisible || !row) {
    return null
  }

  const following = virtualItems
    .slice(virtualItems.indexOf(firstVisible) + 1)
    .filter((item) => rows[item.index] != null)
  return {
    fallbackKeys: following.map((item) => getRowKey(rows[item.index])),
    fallbackOffsets: following.map((item) => scrollTop - item.start),
    key: getRowKey(row),
    offset: Math.max(allowNegativeOffset ? -Infinity : 0, scrollTop - firstVisible.start),
    scrollTop
  }
}
