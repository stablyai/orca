import { useCallback, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import type React from 'react'
import { flushSync } from 'react-dom'
import {
  measureElement as measureVirtualElementSize,
  useVirtualizer
} from '@tanstack/react-virtual'
import type { Range } from '@tanstack/react-virtual'
import {
  estimateRenderRowSize,
  extractWorktreeVirtualRowIndexes,
  getStickyHeaderIndexes,
  type ActiveStickyIndexes,
  getVirtualRowIndex,
  GROUP_HEADER_ROW_HEIGHT,
  WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP
} from './virtual-rows'
import {
  getLiftableRowKey,
  useLiftedRowsScroll,
  type LiftedRows
} from '@/lib/list-interaction/lifted-virtual-rows'
import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { getRenderRowKey } from '../listing/render-row'
import type { LineageRowProjection } from '../listing/lineage-row-projection'
import type { RenderRow } from '../listing/render-row'
import { getWorktreeSidebarRevealTopInset } from '../navigation/worktree-sidebar-reveal'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { createSidebarSmoothReveal } from './sidebar-smooth-reveal'

export type WorktreeListVirtualizer = ReturnType<typeof useWorktreeListVirtualizer>

// Read the render window inside the TanStack adapter. The instance itself mutates in place.
export function useSidebarRowsVirtualizer<TItemElement extends Element>(
  options: Parameters<typeof useVirtualizer<HTMLDivElement, TItemElement>>[0]
) {
  const virtualizer = useVirtualizer(options)
  return {
    virtualizer,
    totalSize: virtualizer.getTotalSize(),
    virtualRows: virtualizer.getVirtualItems()
  }
}

// Guard virtual row identity so recycled DOM nodes cannot overwrite another slot’s measured height.
export function useWorktreeListVirtualizer(args: {
  projection: LineageRowProjection
  renderRows: RenderRow[]
  /** Rows a multi-card drag has picked up. */
  lifted: LiftedRows
  firstHeaderIndex: number
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollOffsetRef: React.MutableRefObject<number>
  programmaticScrollMarks: ProgrammaticScrollMarks
}) {
  const { renderRows, lifted, firstHeaderIndex, scrollRef, scrollOffsetRef } = args
  const stickyHeaderIndexes = useMemo(() => getStickyHeaderIndexes(renderRows), [renderRows])
  const hasHostHeaders = stickyHeaderIndexes.some(
    (index) => renderRows[index]?.type === 'host-header'
  )
  const activeStickyRef = useRef<ActiveStickyIndexes>({
    hostIndex: null,
    groupIndex: null,
    hostPush: null,
    groupPush: null
  })
  const stickyRangeStartIndexRef = useRef(0)
  const pendingCardResize = useRef(false)
  const [, commitRowPositions] = useReducer((revision: number) => revision + 1, 0)

  const getVirtualItemKey = useCallback(
    (index: number) => {
      const row = renderRows[index]
      if (!row) {
        return `__stale_${index}`
      }
      return getLiftableRowKey(getRenderRowKey(row), lifted)
    },
    [lifted, renderRows]
  )
  const getExpectedVirtualRowKey = useCallback(
    (element: Element) => {
      const index = getVirtualRowIndex(element)
      const row = index === null ? undefined : renderRows[index]
      return row ? getRenderRowKey(row) : null
    },
    [renderRows]
  )
  const isCurrentVirtualRowElement = useCallback(
    (element: Element) => {
      const expectedKey = getExpectedVirtualRowKey(element)
      return (
        element.isConnected &&
        expectedKey !== null &&
        element.getAttribute('data-worktree-virtual-row-key') === expectedKey
      )
    },
    [getExpectedVirtualRowKey]
  )
  const measureCurrentVirtualRowElement = useCallback(
    (
      element: HTMLDivElement,
      entry: ResizeObserverEntry | undefined,
      instance: Parameters<typeof measureVirtualElementSize<HTMLDivElement>>[2]
    ) => {
      // A sync scroll correction can mount refs before TanStack delivers the outer resize notification.
      if (!entry) {
        pendingCardResize.current = false
      }
      if (!isCurrentVirtualRowElement(element)) {
        const index = getVirtualRowIndex(element)
        const measured = instance.getVirtualItems().find((item) => item.index === index)
        // Why: a stale ResizeObserver row after remount would write a wrong height; return current size to no-op it.
        return (
          measured?.size ??
          estimateRenderRowSize(
            renderRows,
            index ?? -1,
            firstHeaderIndex,
            activeStickyRef.current.groupIndex
          )
        )
      }
      const index = getVirtualRowIndex(element)
      if (
        index !== null &&
        (renderRows[index]?.type === 'header' || renderRows[index]?.type === 'host-header')
      ) {
        return estimateRenderRowSize(
          renderRows,
          index,
          firstHeaderIndex,
          activeStickyRef.current.groupIndex
        )
      }
      const row = index === null ? undefined : renderRows[index]
      if (row?.type === 'item' || row?.type === 'folder-workspace') {
        const box = entry?.borderBoxSize?.[0]
        // Why: Math.round in TanStack's default measureElement rounds fractional card heights down, overlapping rows.
        if (box) {
          const height = Math.ceil(box.blockSize)
          const previous = instance.itemSizeCache.get(getRenderRowKey(row))
          if (previous !== undefined && previous !== height) {
            pendingCardResize.current = true
          }
          return height
        }
        return measureVirtualElementSize(element, entry, instance)
      }
      // Why: TanStack returns the cached slot size for entry-less measures, so the gap must be added to the DOM box or it compounds on every remeasure.
      const box = entry?.borderBoxSize?.[0]
      return Math.round(box ? box.blockSize : element.offsetHeight) + 6
    },
    [firstHeaderIndex, isCurrentVirtualRowElement, renderRows]
  )

  const [smoothScrollRevision, onRetired] = useReducer((revision: number) => revision + 1, 0)
  const smoothReveal = useMemo(
    () => createSidebarSmoothReveal({ marks: args.programmaticScrollMarks, onRetired }),
    [args.programmaticScrollMarks, onRetired]
  )
  const estimateSize = (index: number): number => {
    const frame = args.projection.frames[index]
    return (
      (args.projection.tree && renderRows[index]?.type === 'item'
        ? GROUP_HEADER_ROW_HEIGHT
        : estimateRenderRowSize(
            renderRows,
            index,
            firstHeaderIndex,
            activeStickyRef.current.groupIndex
          )) +
      (renderRows[index]?.type === 'item' || renderRows[index]?.type === 'folder-workspace'
        ? frame.before + frame.closing + frame.after
        : 0)
    )
  }
  const getOwnRowKey = (index: number): string => getRenderRowKey(renderRows[index]!)
  const { virtualizer } = useSidebarRowsVirtualizer<HTMLDivElement>({
    count: renderRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => lifted.get(getOwnRowKey(index)) ?? estimateSize(index),
    measureElement: measureCurrentVirtualRowElement,
    onChange: (_, sync) => {
      if (pendingCardResize.current) {
        pendingCardResize.current = false
        // TanStack already flushes scroll corrections. In-view resizes also need offsets before paint.
        if (!sync) {
          flushSync(commitRowPositions)
        }
      }
    },
    // Why: TanStack memoizes rangeExtractor by identity; header indexes must be deps or sticky slots go stale.
    rangeExtractor: useCallback(
      (range: Range) => {
        stickyRangeStartIndexRef.current = range.startIndex
        return extractWorktreeVirtualRowIndexes({
          range,
          stickyHeaderIndexes,
          rows: renderRows
        })
      },
      [renderRows, stickyHeaderIndexes]
    ),
    overscan: 10,
    gap: WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP,
    // Why: the sticky group header lives inside the virtual list, so scroll math needs the same top inset as the DOM reveal.
    scrollPaddingStart: getWorktreeSidebarRevealTopInset(hasHostHeaders),
    // Why: seed scrollOffset from the ref (not 0) so the first getVirtualItems() after remount picks the right rows.
    initialOffset: () => scrollOffsetRef.current,
    scrollToFn: smoothReveal.scrollTo,
    observeElementOffset: smoothReveal.observeOffset,
    getItemKey: getVirtualItemKey
  })
  // Header heights are never read from the DOM, so replace the cached ones when the card style changes, and in
  // Compact tree when a project gains or loses the row its header draws.
  const { tree } = args.projection
  const sizedHeaders = useRef({ tree, renderRows })
  useLayoutEffect(() => {
    const sized = sizedHeaders.current
    if (sized.tree === tree && (!tree || sized.renderRows === renderRows)) {
      return
    }
    sizedHeaders.current = { tree, renderRows }
    renderRows.forEach((row, index) => {
      if (row.type === 'header') {
        virtualizer.resizeItem(index, estimateSize(index))
      }
    })
  })
  useLiftedRowsScroll({
    lifted,
    virtualizer,
    getContent: () =>
      scrollRef.current?.querySelector<HTMLElement>('[data-worktree-sidebar-content]') ?? null,
    getRowKey: getOwnRowKey,
    estimateSize,
    onScroll: supersedeVirtualizedScrollAnchorRestore,
    onScrolled: requestVirtualizedScrollAnchorRecord
  })

  return {
    virtualizer,
    smoothScrollRevision,
    programmaticScrollMarks: args.programmaticScrollMarks,
    rowIndexByKey: args.projection.rowIndexByKey,
    restoreSignal: args.projection.restoreSignal,
    isCurrentVirtualRowElement,
    stickyHeaderIndexes,
    activeStickyRef,
    stickyRangeStartIndexRef
  }
}
