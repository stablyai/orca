import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { useRowMeasurements } from './use-row-measurements'

// Small lists stay in natural flow; windowing pays off only at larger sizes.
export const VIRTUALIZED_LIST_MIN_ROWS = 50
export const VIRTUALIZED_LIST_ROW_HEIGHT_PX = 24
export const VIRTUALIZED_LIST_OVERSCAN = 10

/** Relative tops plus scrollTop yield the container’s content offset, independent of scrolling. */
export function measureVirtualizedListScrollMargin(
  container: HTMLElement,
  scrollElement: HTMLElement
): number {
  return Math.round(
    container.getBoundingClientRect().top -
      scrollElement.getBoundingClientRect().top +
      scrollElement.scrollTop
  )
}

/** Observe list/sibling layout shifts, excluding subtree mutations because windowed row churn cannot move the list’s origin. */
export function observeVirtualizedListScrollMargin(
  container: HTMLElement,
  scrollElement: HTMLElement,
  onLayout: () => void
): () => void {
  const resizeObserver = new ResizeObserver(onLayout)
  resizeObserver.observe(container)
  resizeObserver.observe(scrollElement)
  let observedChildren = new Set<Element>()

  const observeScrollerChildren = (): void => {
    const currentChildren = new Set(scrollElement.children)
    // Prune detached sibling targets so long-lived lists do not retain stale DOM.
    for (const child of observedChildren) {
      if (!currentChildren.has(child) && child !== container) {
        resizeObserver.unobserve(child)
      }
    }
    for (const child of currentChildren) {
      resizeObserver.observe(child)
    }
    observedChildren = currentChildren
  }
  observeScrollerChildren()

  // Re-observe direct scroller children when siblings change so later resizes update this list’s offset.
  const mutationObserver = new MutationObserver(() => {
    observeScrollerChildren()
    onLayout()
  })
  mutationObserver.observe(scrollElement, { childList: true })

  return () => {
    resizeObserver.disconnect()
    mutationObserver.disconnect()
  }
}

// The observer lives until scroller detach. Keep the rows out of its closure scope.
function useScrollMargin(
  containerRef: React.RefObject<HTMLDivElement | null>,
  scrollElement: HTMLDivElement | null,
  virtualize: boolean
): number {
  const [scrollMargin, setScrollMargin] = useState(0)
  // Shared scrollers need this list’s offset; measure on attachment/layout shifts, never ordinary renders.
  useLayoutEffect(() => {
    if (!virtualize) {
      return
    }
    const container = containerRef.current
    if (!container || !scrollElement) {
      return
    }

    const updateMargin = (): void => {
      const nextMargin = measureVirtualizedListScrollMargin(container, scrollElement)
      setScrollMargin((current) => (current === nextMargin ? current : nextMargin))
    }

    updateMargin()
    return observeVirtualizedListScrollMargin(container, scrollElement, updateMargin)
  }, [containerRef, scrollElement, virtualize])

  return scrollMargin
}

// The virtualizer retains its first callbacks. Keep them outside the scope that holds the rows.
function scrollOptions(scrollElement: HTMLDivElement | null) {
  return {
    getScrollElement: () => scrollElement,
    // Threshold crossing first attaches the virtualizer. Preserve the scroller's position.
    initialOffset: () => scrollElement?.scrollTop ?? 0
  }
}

function useRowRange(activeIndex: number, stickyIndexes: readonly number[]) {
  // Written by rangeExtractor during measurement, read by the same render's row loop.
  const pinnedIndexRef = useRef(-1)
  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indexes = defaultRangeExtractor(range)
      const extra: number[] = []
      // Tab and Shift+Tab must reach the active row's neighbors.
      if (activeIndex >= 0) {
        for (const index of [activeIndex - 1, activeIndex, activeIndex + 1]) {
          if (index >= 0 && index < range.count) {
            extra.push(index)
          }
        }
      }
      let pinned = -1
      for (const index of stickyIndexes) {
        if (index > range.startIndex) {
          break
        }
        pinned = index
      }
      pinnedIndexRef.current = pinned
      if (pinned >= 0) {
        extra.push(pinned)
      }
      if (extra.every((index) => indexes.includes(index))) {
        return indexes
      }
      return [...new Set([...indexes, ...extra])].sort((a, b) => a - b)
    },
    [activeIndex, stickyIndexes]
  )

  return { rangeExtractor, pinnedIndexRef }
}

function RowContent<TRow>({
  row,
  renderRow
}: {
  row: TRow
  renderRow: (row: TRow) => React.ReactNode
}): React.ReactNode {
  return renderRow(row)
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: memo preserves the row and renderer's shared generic type.
const MemoRowContent = memo(RowContent) as typeof RowContent

export function VirtualizedList<TRow>({
  rows,
  getRowKey,
  renderRow,
  scrollElement,
  estimateRowHeightPx = VIRTUALIZED_LIST_ROW_HEIGHT_PX,
  activeRowKey,
  revealActiveRow = true,
  revealActiveRowOnKeyChangeOnly = false,
  revealActiveRowOnMount = true,
  minimumRows = VIRTUALIZED_LIST_MIN_ROWS,
  announceListPosition = false,
  hasUnloadedRows,
  stickyRowKeys,
  stickyRowHeightPx = 0,
  scrollPaddingStart = 0,
  scrollPaddingEnd = 0,
  fixedRowHeight = false,
  scrollResetKey
}: {
  rows: readonly TRow[]
  getRowKey: (row: TRow) => string
  renderRow: (row: TRow) => React.ReactNode
  // State tracks scroller attachment; ancestor refs arrive after mount effects and alone would leave the virtualizer unobserved.
  scrollElement: HTMLDivElement | null
  // Callers supply different row padding; wrong initial estimates jump the scrollbar before measurement corrects them.
  /** A function where rows of different kinds differ in height. */
  estimateRowHeightPx?: number | ((row: TRow) => number)
  // Why: keyboard-driven lists must mount and reveal selections outside the current window.
  activeRowKey?: string
  // Off where the active row follows DOM focus: scrolling on pointer down would move the row from under the click.
  revealActiveRow?: boolean
  // Lists whose active row follows focus: a reorder that only shifts that row must not scroll back to it.
  revealActiveRowOnKeyChangeOnly?: boolean
  // Off where the scroller opens at its top, with content above the rows that must stay in view.
  revealActiveRowOnMount?: boolean
  minimumRows?: number
  // Expose list semantics only by opt-in on the windowed path; small fragments have no role container, and other surfaces own their a11y roles.
  announceListPosition?: boolean
  // Paged callers cannot announce loaded count as total; ARIA represents unknown totals as -1.
  hasUnloadedRows?: boolean
  // Group headings that pin to the scroller top; the windowed path keeps the current one mounted in flow.
  stickyRowKeys?: ReadonlySet<string>
  // Height a pinned heading covers, so revealing a row never parks it underneath.
  stickyRowHeightPx?: number
  // Sticky siblings in a shared scroller can cover either edge.
  scrollPaddingStart?: number
  scrollPaddingEnd?: number
  // Skip ResizeObserver measurement when every row renders at estimateRowHeightPx.
  fixedRowHeight?: boolean
  // A change scrolls to the top, e.g. when a filter replaces the rows in a reused scroller.
  scrollResetKey?: string
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  // The row last revealed, and in which scroller, so a list that reattaches reveals again.
  const revealedRef = useRef<{ key: string; scrollElement: HTMLDivElement } | null>(null)
  const virtualize = rows.length >= minimumRows
  const activeIndex = useMemo(
    () =>
      activeRowKey === undefined ? -1 : rows.findIndex((row) => getRowKey(row) === activeRowKey),
    [activeRowKey, getRowKey, rows]
  )
  const stickyIndexes = useMemo(() => {
    if (!stickyRowKeys || stickyRowKeys.size === 0) {
      return []
    }
    const indexes: number[] = []
    rows.forEach((row, index) => {
      if (stickyRowKeys.has(getRowKey(row))) {
        indexes.push(index)
      }
    })
    return indexes
  }, [getRowKey, rows, stickyRowKeys])

  const { rangeExtractor, pinnedIndexRef } = useRowRange(activeIndex, stickyIndexes)
  const scrollMargin = useScrollMargin(containerRef, scrollElement, virtualize)
  const measurementOptions = useRowMeasurements(rows, getRowKey, estimateRowHeightPx)
  const virtualizer = useVirtualizer({
    ...measurementOptions,
    ...scrollOptions(scrollElement),
    count: rows.length,
    // Disabled nulls scrollOffset, so initialOffset() cannot latch 0 pre-attach.
    enabled: virtualize && scrollElement !== null,
    overscan: VIRTUALIZED_LIST_OVERSCAN,
    rangeExtractor,
    scrollMargin,
    scrollPaddingStart: scrollPaddingStart + (stickyIndexes.length > 0 ? stickyRowHeightPx : 0),
    scrollPaddingEnd,
    useFlushSync: false
  })

  const scrollResetKeyRef = useRef(scrollResetKey)
  useLayoutEffect(() => {
    if (scrollResetKeyRef.current === scrollResetKey) {
      return
    }
    scrollResetKeyRef.current = scrollResetKey
    // A raw scrollTop write leaves the virtualizer's offset stale; its next row measurement scrolls back.
    if (virtualize) {
      virtualizer.scrollToOffset(0)
      // The browser reports the scroll after painting; until then the rows of the old offset would leave the list blank.
      scrollElement?.dispatchEvent(new Event('scroll'))
    } else if (scrollElement) {
      scrollElement.scrollTop = 0
    }
  }, [scrollElement, scrollResetKey, virtualize, virtualizer])

  useLayoutEffect(() => {
    if (!scrollElement || activeRowKey === undefined || !revealActiveRow) {
      revealedRef.current = null
      return
    }
    if (!virtualize) {
      // In natural flow the row is already where the user left it; crossing the threshold must not jump to it.
      if (revealActiveRowOnKeyChangeOnly) {
        revealedRef.current = { key: activeRowKey, scrollElement }
      }
      return
    }
    if (!revealActiveRowOnMount && revealedRef.current === null) {
      revealedRef.current = { key: activeRowKey, scrollElement }
      return
    }
    const revealed = revealedRef.current
    if (
      activeIndex < 0 ||
      (revealActiveRowOnKeyChangeOnly &&
        revealed?.key === activeRowKey &&
        revealed.scrollElement === scrollElement)
    ) {
      return
    }
    revealedRef.current = { key: activeRowKey, scrollElement }
    virtualizer.scrollToIndex(activeIndex, { align: 'auto' })
  }, [
    activeIndex,
    activeRowKey,
    revealActiveRow,
    revealActiveRowOnKeyChangeOnly,
    revealActiveRowOnMount,
    scrollElement,
    virtualize,
    virtualizer
  ])

  // Why not the window's count: the window is what AT must not be able to hear.
  const announcedSetSize = hasUnloadedRows ? -1 : rows.length

  if (!virtualize) {
    return <>{rows.map((row) => renderRow(row))}</>
  }

  return (
    <div
      ref={containerRef}
      data-testid="virtualized-list"
      role={announceListPosition ? 'list' : undefined}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((item) => {
        const row = rows[item.index]
        if (row === undefined) {
          return null
        }
        const pinned = item.index === pinnedIndexRef.current
        return (
          <div
            key={item.key}
            ref={fixedRowHeight ? undefined : virtualizer.measureElement}
            data-index={item.index}
            role={announceListPosition ? 'listitem' : undefined}
            aria-setsize={announceListPosition ? announcedSetSize : undefined}
            aria-posinset={announceListPosition ? item.index + 1 : undefined}
            className={pinned ? 'sticky top-0 z-10 w-full' : 'absolute top-0 left-0 w-full'}
            // Item positions include scroller-wide scrollMargin; subtract it for container-relative placement.
            // The pinned heading stays in flow at the container top so `sticky` holds it against the scroller.
            style={
              pinned
                ? undefined
                : fixedRowHeight
                  ? {
                      height: item.size,
                      transform: `translateY(${item.start - scrollMargin}px)`
                    }
                  : { transform: `translateY(${item.start - scrollMargin}px)` }
            }
          >
            <MemoRowContent row={row} renderRow={renderRow} />
          </div>
        )
      })}
    </div>
  )
}
