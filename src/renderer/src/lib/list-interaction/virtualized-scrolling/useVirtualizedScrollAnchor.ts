import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type MutableRefObject,
  type RefObject
} from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import {
  anchorToVisibleRow,
  findVirtualizedDomScrollAnchor,
  getVirtualizedScrollAnchorForOffset,
  type ScrollAnchorItemRect
} from './virtualized-scroll-anchor-recording'
import { hasLayoutBox } from '../virtualized-hidden-row-measurement'
import { createVirtualizedScrollAnchorListener } from './virtualized-scroll-anchor-listener'
import { reanchorAfterReorder } from './virtualized-scroll-anchor-reorder'
import { runVirtualizedScrollAnchorRestore } from './virtualized-scroll-anchor-restore'
import type { ProgrammaticScrollMarks } from './programmatic-scroll-marks'

export type VirtualizedScrollAnchor = {
  fallbackKeys?: readonly string[]
  /** Offsets of the leading fallbackKeys that were in view; negative below the viewport top. */
  fallbackOffsets?: readonly number[]
  key: string
  /** In a diff, the first visible line, to work the offset out again at another width. */
  line?: { number: number; count: number; height: number; hidden: number }
  offset: number
  // Detect viewport divergence since recording; absent on anchors persisted by older versions.
  scrollTop?: number
} | null
export const VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT = 'orca-record-virtualized-scroll-anchor'
const RECORD_ANCHOR_SCROLL_IDLE_DELAY_MS = 150

type UseVirtualizedScrollAnchorOptions<
  TRow,
  TScrollElement extends Element,
  TItemElement extends Element
> = {
  anchorRef: MutableRefObject<VirtualizedScrollAnchor>
  getItemElementKey?: (element: TItemElement) => string | null
  getItemElementRect?: (element: TItemElement) => ScrollAnchorItemRect
  getRowKey: (row: TRow) => string
  hasDirectScrollInput?: () => boolean
  // Keep restoring the anchor after every layout change. An unmarked scroll lets go of it; a press or key in a row holds that row where it is.
  holdAnchor?: boolean
  itemElementSelector?: string
  // For lists that re-rank on their own: stay put instead of following the anchor row to its new rank.
  keepPlaceOnReorder?: boolean
  // Marks avoid jank-sensitive input windows; callers must mark every programmatic write, including scrollToFn.
  programmaticScrollMarks?: ProgrammaticScrollMarks
  recordAnchorOnCleanup?: boolean
  // Prevent passive remount scrolls from teaching external recorders a transient row.
  recordAnchorOnScroll?: boolean
  // Follow rekeyed rows that did not move instead of falling back to a neighbor.
  rekeyedRowKeys?: ReadonlyMap<string, string>
  // Reuse a caller’s stable key/index map to avoid rebuilding it; it must agree with getRowKey over rows.
  rowIndexByKey?: ReadonlyMap<string, number>
  // Constant per list. Disable when the virtualizer already starts at the saved offset (initialOffset).
  restoreOffsetOnAttach?: boolean
  // Restore on structural signal changes or pending convergence; measurement churn belongs to the virtualizer.
  restoreSignal?: string
  rows: readonly TRow[]
  scrollElementRef: RefObject<TScrollElement | null>
  scrollOffsetRef: MutableRefObject<number>
  shouldSkipRestore?: () => boolean
  totalSize: number
  virtualizer: Virtualizer<TScrollElement, TItemElement>
}

/** Preserve the top visible row and within-row offset as rows disappear or change height; pixel offsets alone cannot identify the same content. The returned ref is true while a restore is pending or the anchor is held. */
export function useVirtualizedScrollAnchor<
  TRow,
  TScrollElement extends Element,
  TItemElement extends Element
>({
  anchorRef,
  getItemElementKey,
  getItemElementRect,
  getRowKey,
  hasDirectScrollInput,
  holdAnchor = false,
  itemElementSelector,
  keepPlaceOnReorder = false,
  programmaticScrollMarks,
  recordAnchorOnCleanup = true,
  recordAnchorOnScroll = true,
  rekeyedRowKeys,
  restoreOffsetOnAttach = true,
  restoreSignal,
  rowIndexByKey: providedRowIndexByKey,
  rows,
  scrollElementRef,
  scrollOffsetRef,
  shouldSkipRestore,
  totalSize,
  virtualizer
}: UseVirtualizedScrollAnchorOptions<
  TRow,
  TScrollElement,
  TItemElement
>): MutableRefObject<boolean> {
  const rowIndexByKey = useMemo<ReadonlyMap<string, number>>(() => {
    if (providedRowIndexByKey) {
      return providedRowIndexByKey
    }
    const indexByKey = new Map<string, number>()
    rows.forEach((row, index) => {
      indexByKey.set(getRowKey(row), index)
    })
    return indexByKey
  }, [getRowKey, providedRowIndexByKey, rows])
  // Keep the source-row anchor until rendered geometry confirms restoration.
  const pendingRestoreRef = useRef(false)

  const recordVirtualScrollAnchor = useCallback(
    (scrollTop: number) => {
      anchorRef.current = getVirtualizedScrollAnchorForOffset({
        allowNegativeOffset: holdAnchor,
        getRowKey,
        rows,
        scrollTop,
        virtualItems: virtualizer.getVirtualItems()
      })
    },
    [anchorRef, getRowKey, holdAnchor, rows, virtualizer]
  )

  const recordScrollAnchor = useCallback(
    (scrollTop: number, pressed?: EventTarget | null) => {
      if (pendingRestoreRef.current) {
        return
      }
      const scrollElement = scrollElementRef.current
      if (scrollElement && itemElementSelector && getItemElementKey) {
        const domAnchor = findVirtualizedDomScrollAnchor<TItemElement>({
          allowNegativeOffset: holdAnchor,
          getItemElementKey,
          getItemElementRect,
          itemElementSelector,
          rowIndexByKey,
          scrollElement
        })
        if (domAnchor) {
          const pressedRow =
            pressed instanceof Element ? pressed.closest<TItemElement>(itemElementSelector) : null
          anchorRef.current = anchorToVisibleRow(
            domAnchor,
            pressedRow && getItemElementKey(pressedRow)
          )
          return
        }
      }

      anchorRef.current = getVirtualizedScrollAnchorForOffset({
        allowNegativeOffset: holdAnchor,
        getRowKey,
        rows,
        scrollTop,
        virtualItems: virtualizer.getVirtualItems()
      })
    },
    [
      anchorRef,
      getItemElementKey,
      getItemElementRect,
      getRowKey,
      holdAnchor,
      itemElementSelector,
      rowIndexByKey,
      rows,
      scrollElementRef,
      virtualizer
    ]
  )

  // Row changes must not re-register this listener: cleanup would overwrite the pre-delete anchor.
  const recordScrollAnchorRef = useRef(recordScrollAnchor)
  recordScrollAnchorRef.current = recordScrollAnchor
  const recordVirtualScrollAnchorRef = useRef(recordVirtualScrollAnchor)
  recordVirtualScrollAnchorRef.current = recordVirtualScrollAnchor
  const hasDirectScrollInputRef = useRef(hasDirectScrollInput)
  hasDirectScrollInputRef.current = hasDirectScrollInput
  const recordAnchorOnCleanupRef = useRef(recordAnchorOnCleanup)
  recordAnchorOnCleanupRef.current = recordAnchorOnCleanup
  const recordAnchorOnScrollRef = useRef(recordAnchorOnScroll)
  recordAnchorOnScrollRef.current = recordAnchorOnScroll
  const programmaticScrollMarksRef = useRef(programmaticScrollMarks)
  programmaticScrollMarksRef.current = programmaticScrollMarks
  const prevRestoreSignalRef = useRef<string | undefined>(undefined)
  const prevRowIndexByKeyRef = useRef(rowIndexByKey)

  // Some lists render their scroller only once they have rows, after this hook first ran.
  const hasRows = rows.length > 0
  useLayoutEffect(() => {
    const el = scrollElementRef.current
    if (!el) {
      return
    }

    let frameId: number | null = null
    let idleTimerId: number | null = null
    const cancelScheduledRecord = (): void => {
      if (idleTimerId !== null) {
        window.clearTimeout(idleTimerId)
        idleTimerId = null
      }
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId)
        frameId = null
      }
    }
    const scheduleRecordAnchor = (): void => {
      cancelScheduledRecord()
      idleTimerId = window.setTimeout(() => {
        idleTimerId = null
        // Defer anchor layout reads until the frame after wheel scrolling becomes idle.
        frameId = window.requestAnimationFrame(() => {
          frameId = null
          recordScrollAnchorRef.current(el.scrollTop)
        })
      }, RECORD_ANCHOR_SCROLL_IDLE_DELAY_MS)
    }
    const recordCurrentAnchor = (pressed?: EventTarget | null): void => {
      cancelScheduledRecord()
      scrollOffsetRef.current = el.scrollTop
      recordScrollAnchorRef.current(el.scrollTop, pressed)
    }
    const { onScroll, cancelMountRestore } = createVirtualizedScrollAnchorListener({
      el,
      getHasDirectScrollInput: () => hasDirectScrollInputRef.current,
      getMarks: () => programmaticScrollMarksRef.current,
      getRecordAnchorOnScroll: () => recordAnchorOnScrollRef.current,
      onProgrammaticScroll: (scrollTop) => {
        // Track our settled writes so the next divergence check cannot misread them as user input.
        scrollOffsetRef.current = scrollTop
        const anchor = anchorRef.current
        if (anchor && anchor.scrollTop !== undefined) {
          anchor.scrollTop = scrollTop
        }
      },
      pendingRestoreRef,
      recordCurrentAnchor,
      recordUserScroll: (scrollTop) => {
        scrollOffsetRef.current = scrollTop
        recordVirtualScrollAnchorRef.current(scrollTop)
        scheduleRecordAnchor()
      },
      targetOffset: restoreOffsetOnAttach ? scrollOffsetRef.current : 0,
      scrollOffsetRef
    })
    const recordRequestedAnchor = (event: Event): void => {
      cancelMountRestore()
      pendingRestoreRef.current = false
      cancelScheduledRecord()
      if (event instanceof CustomEvent && event.detail?.cancelRestore === true) {
        anchorRef.current = null
        scrollOffsetRef.current = el.scrollTop
        const targetOffset: unknown = event.detail.targetOffset
        if (typeof targetOffset === 'number' && targetOffset !== el.scrollTop) {
          programmaticScrollMarksRef.current?.mark(targetOffset)
        }
        return
      }
      if (event instanceof CustomEvent && event.detail?.deferDomMeasurement === true) {
        scrollOffsetRef.current = el.scrollTop
        recordVirtualScrollAnchorRef.current(el.scrollTop)
        scheduleRecordAnchor()
        return
      }
      recordCurrentAnchor(event.target)
      pendingRestoreRef.current = holdAnchor
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, recordRequestedAnchor)
    if (holdAnchor) {
      // Capture: editors inside the list stop these events.
      el.addEventListener('pointerdown', recordRequestedAnchor, { capture: true, passive: true })
      el.addEventListener('keydown', recordRequestedAnchor, { capture: true, passive: true })
    }
    return () => {
      cancelScheduledRecord()
      if (recordAnchorOnCleanupRef.current) {
        scrollOffsetRef.current = el.scrollTop
        recordScrollAnchorRef.current(el.scrollTop)
      }
      el.removeEventListener(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, recordRequestedAnchor)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('pointerdown', recordRequestedAnchor, { capture: true })
      el.removeEventListener('keydown', recordRequestedAnchor, { capture: true })
    }
    // Otherwise only stable values: cleanup on every row change would overwrite the pre-delete anchor.
  }, [anchorRef, hasRows, holdAnchor, restoreOffsetOnAttach, scrollElementRef, scrollOffsetRef])

  const heldViewportHeight = holdAnchor ? virtualizer.scrollRect?.height : undefined
  useLayoutEffect(() => {
    const el = scrollElementRef.current
    const signalChanged = prevRestoreSignalRef.current !== restoreSignal
    if (el && restoreSignal !== undefined) {
      prevRestoreSignalRef.current = restoreSignal
      if (keepPlaceOnReorder && signalChanged && anchorRef.current) {
        anchorRef.current = reanchorAfterReorder(
          anchorRef.current,
          prevRowIndexByKeyRef.current,
          rowIndexByKey
        )
      }
      prevRowIndexByKeyRef.current = rowIndexByKey
    }
    const anchor = anchorRef.current
    if (!anchor || !el) {
      return
    }
    if (restoreSignal !== undefined) {
      if (!signalChanged && !pendingRestoreRef.current) {
        // Let the virtualizer handle measurement churn; restoring without structural change would fight user scrolling.
        return
      }
      // Why: pending restores own layout shifts; unmarked user scrolls disarm them in the listener.
      if (anchor.scrollTop !== undefined && (holdAnchor || !pendingRestoreRef.current)) {
        const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
        const clampExplained =
          anchor.scrollTop > maxScrollTop + 1 && el.scrollTop >= maxScrollTop - 2
        const marked = programmaticScrollMarksRef.current?.hasPendingScrollOffset(
          el.scrollTop,
          maxScrollTop
        )
        if (Math.abs(el.scrollTop - anchor.scrollTop) > 1 && !clampExplained && !marked) {
          // Viewport divergence unexplained by browser clamping is user input; preserve their position.
          pendingRestoreRef.current = false
          return
        }
      }
      // Arm before input guards so skipped structural restores retry; the scroll listener disarms on user input.
      pendingRestoreRef.current = true
    }
    if (holdAnchor && !hasLayoutBox(el)) {
      // A hidden list reads as scrolled to 0; its place waits until it shows again.
      return
    }
    if (
      holdAnchor &&
      !signalChanged &&
      el.clientHeight > 0 &&
      anchor.offset < 2 - el.clientHeight
    ) {
      // A shorter pane cut the held row off; hold what is in view instead.
      pendingRestoreRef.current = false
      recordScrollAnchor(el.scrollTop)
      pendingRestoreRef.current = true
      if (anchorRef.current) {
        return
      }
      // No row has rendered there yet, so the restore still has to land.
      anchorRef.current = anchor
    }
    if (virtualizer.isScrolling && hasDirectScrollInputRef.current?.() === true) {
      // Avoid fighting active wheel input; programmatic remount scrolls still need anchor correction.
      return
    }
    if (shouldSkipRestore?.()) {
      return
    }

    return runVirtualizedScrollAnchorRestore({
      anchor,
      anchorRef,
      el,
      getItemElementKey,
      getItemElementRect,
      holdAnchor,
      itemElementSelector,
      pendingRestoreRef,
      programmaticScrollMarks: programmaticScrollMarksRef.current,
      recordScrollAnchor,
      rekeyedRowKeys,
      rowIndexByKey,
      scrollOffsetRef,
      virtualizer
    })
  }, [
    anchorRef,
    getItemElementKey,
    getItemElementRect,
    holdAnchor,
    heldViewportHeight,
    itemElementSelector,
    keepPlaceOnReorder,
    recordScrollAnchor,
    rekeyedRowKeys,
    restoreSignal,
    rowIndexByKey,
    scrollElementRef,
    scrollOffsetRef,
    shouldSkipRestore,
    totalSize,
    virtualizer,
    virtualizer.isScrolling
  ])

  return pendingRestoreRef
}
