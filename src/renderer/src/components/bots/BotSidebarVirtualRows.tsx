import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefCallback
} from 'react'
import { observeElementOffset, observeElementRect, type Range } from '@tanstack/react-virtual'
import { useLoadingPlaceholder } from '@/components/sidebar/SidebarLoadingStatus'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import { useSidebarRowsVirtualizer } from '@/components/sidebar/worktree-list/viewport/use-virtualizer'
import {
  hasLayoutBox,
  measureVirtualRowRetainingHiddenSize
} from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import {
  botSidebarVirtualScrollers,
  getBotSidebarVirtualIndexes
} from './bot-sidebar-virtual-scroll'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'

const ESTIMATED_ENTRY_HEIGHT = 48

function sidebarList(node: HTMLDivElement | null): HTMLDivElement | null {
  return node?.closest<HTMLDivElement>('[data-bot-sidebar-list]') ?? null
}

// Search hides the same list. Keep its last viewport and scroll offset while results are showing.
const observeListRect: typeof observeElementRect = (instance, report) =>
  observeElementRect(instance, (rect) => {
    if (rect.height > 0) {
      report(rect)
    }
  })

const observeListOffset: typeof observeElementOffset = (instance, report) =>
  observeElementOffset(instance, (offset, scrolling) => {
    if (instance.scrollElement && hasLayoutBox(instance.scrollElement)) {
      report(offset, scrolling)
    }
  })

function usePreviewMount(
  rowsRef: React.RefObject<HTMLDivElement | null>,
  revealPreview: (node: HTMLDivElement | null) => void,
  virtualRows: readonly unknown[]
): (node: HTMLDivElement | null) => void {
  // Child refs attach before layout. Only a later lazy mount needs its own reveal.
  const layoutReady = useRef(false)
  useLayoutEffect(() => {
    revealPreview(rowsRef.current)
    layoutReady.current = true
    return () => {
      layoutReady.current = false
    }
  }, [rowsRef, revealPreview, virtualRows])
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (node && layoutReady.current) {
        revealPreview(node)
      }
    },
    [revealPreview]
  )
}

export function BotSidebarVirtualRows<
  Entry extends { id: string; kind?: 'bot' | 'group' | 'folder' | 'drop-gap'; height?: number }
>({
  entries,
  getPendingEntry,
  draggingId,
  liftedKeys,
  liftFromFlow = false,
  revealId,
  previewId,
  renderEntry
}: {
  entries: readonly Entry[]
  getPendingEntry?: () => Promise<unknown> | null
  draggingId: string | null
  liftedKeys?: ReadonlySet<string>
  liftFromFlow?: boolean
  revealId: string | undefined
  previewId?: string
  renderEntry: (
    entry: Entry,
    index: number,
    fallback: ReactNode,
    previewRef?: RefCallback<HTMLDivElement>
  ) => ReactNode
}): React.JSX.Element {
  const placeholderRef = useLoadingPlaceholder(getPendingEntry)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  // Not the list's ref: when the list and rows mount together (sidebar reopen, or the first lazy
  // mount with bots already loaded), it attaches after these layout effects, so nothing is measured.
  const rowsRef = useRef<HTMLDivElement>(null)
  const getList = useCallback(() => sidebarList(rowsRef.current), [])
  const indexById = useMemo(() => new Map(entries.map(({ id }, index) => [id, index])), [entries])
  const rangeExtractor = useCallback(
    (range: Range) =>
      getBotSidebarVirtualIndexes(range, indexById, { draggingId, revealId, focusedId, previewId }),
    [indexById, draggingId, revealId, focusedId, previewId]
  )
  const getItemKey = useCallback((index: number) => entries[index]!.id, [entries])
  const estimateSize = useCallback(
    (index: number) => {
      const entry = entries[index]
      return entry?.kind === 'drop-gap' && typeof entry.height === 'number'
        ? entry.height
        : ESTIMATED_ENTRY_HEIGHT
    },
    [entries]
  )
  const { virtualizer, totalSize, virtualRows } = useSidebarRowsVirtualizer<Element>({
    count: entries.length,
    getScrollElement: getList,
    getItemKey,
    estimateSize,
    initialRect: { width: 0, height: ESTIMATED_ENTRY_HEIGHT },
    overscan: 6,
    rangeExtractor,
    observeElementRect: observeListRect,
    observeElementOffset: observeListOffset,
    measureElement: measureVirtualRowRetainingHiddenSize
  })
  // Preserve viewport position when lifted rows above the scroll top leave/re-enter flow.
  const preLiftSnapshotRef = useRef<{
    order: string[]
    sizes: Map<string, number>
    scrollAdjustment: number
    wasLifting: boolean
  }>({ order: [], sizes: new Map(), scrollAdjustment: 0, wasLifting: false })
  useLayoutEffect(() => {
    const list = getList()
    const snap = preLiftSnapshotRef.current
    if (!liftFromFlow) {
      if (snap.wasLifting && list && snap.scrollAdjustment > 0) {
        const unchanged =
          entries.length === snap.order.length &&
          entries.every((entry, idx) => entry.id === snap.order[idx])
        if (unchanged) {
          list.scrollTop += snap.scrollAdjustment
        }
      }
      snap.wasLifting = false
      snap.scrollAdjustment = 0
      snap.order = entries.map((entry) => entry.id)
      const nextSizes = new Map<string, number>()
      virtualizer.measurementsCache.forEach((m, idx) => {
        const id = entries[idx]?.id
        if (id) {
          nextSizes.set(id, m.size)
        }
      })
      snap.sizes = nextSizes
      return
    }
    if (!snap.wasLifting) {
      snap.wasLifting = true
      if (list && list.scrollTop > 0 && draggingId && liftedKeys && liftedKeys.size > 1) {
        const grabbedIdx = snap.order.indexOf(draggingId)
        let removedAbove = 0
        for (let i = 0; i < grabbedIdx; i += 1) {
          const id = snap.order[i]!
          if (liftedKeys.has(id)) {
            removedAbove += snap.sizes.get(id) ?? ESTIMATED_ENTRY_HEIGHT
          }
        }
        const adjustment = Math.min(list.scrollTop, removedAbove)
        if (adjustment > 0) {
          list.scrollTop -= adjustment
          snap.scrollAdjustment = adjustment
        }
      }
    }
  }, [draggingId, entries, getList, liftFromFlow, liftedKeys, virtualizer])
  useLayoutEffect(() => {
    const list = getList()
    if (!list) {
      return
    }
    botSidebarVirtualScrollers.set(list, (id) => {
      const index = indexById.get(id)
      if (index === undefined || !hasLayoutBox(list) || list.clientHeight === 0) {
        return false
      }
      // A rendered row that changed while search hid the list keeps its old size until
      // ResizeObserver reports it, but in flow its real height already sets how far the list
      // scrolls: a jump worked out from the old size stops short of the target. Read them first.
      for (const row of virtualizer.elementsCache.values()) {
        if (row.isConnected) {
          virtualizer.resizeItem(
            virtualizer.indexFromElement(row),
            Math.round(row.getBoundingClientRect().height)
          )
        }
      }
      const offset = virtualizer.getOffsetForIndex(index, 'start')?.[0]
      if (offset === undefined) {
        return false
      }
      // The caller reveals the measured row or a nested child after this coarse jump.
      list.scrollTop = offset
      return true
    })
    return () => {
      botSidebarVirtualScrollers.delete(list)
    }
  }, [getList, indexById, virtualizer])
  // An equally tall lazy row can mount without a range change. Reveal on mount and on spacer changes.
  const revealPreview = useCallback(
    (node: HTMLDivElement | null) => {
      const list = previewId ? sidebarList(node) : null
      if (previewId && list && list.clientHeight > 0) {
        const row = findBotsRevealElement(list, { entryKey: previewId }, 1)
        if (row) {
          revealElementInScrollContainer(list, row, 'instant')
        }
      }
    },
    [previewId]
  )
  const revealOnMount = usePreviewMount(rowsRef, revealPreview, virtualRows)

  // Rendered entries sit in normal flow, with spacers standing in for the rows not rendered. A
  // bot's entry grows after its first measure (its chats load, it unfolds); placed at a measured
  // offset, a stale measure drew the next entry over those lines. In flow, the next entry always
  // starts below it, and a stale measure can only misjudge the spacers.
  const { gaps, tail } = flowSpacers(virtualRows, totalSize)
  return (
    <div ref={rowsRef} className="shrink-0">
      {/* flatMap, not map: nested arrays would key rows by window position and remount them on scroll. */}
      {virtualRows.flatMap(({ key, index }, position) => {
        const entry = entries[index]!
        const gap = gaps[position]!
        return [
          gap > 0 ? <div key={`gap:${key}`} aria-hidden style={{ height: gap }} /> : null,
          <div
            key={key}
            ref={virtualizer.measureElement}
            data-index={index}
            onFocus={(event) => {
              if (event.currentTarget.contains(event.target)) {
                setFocusedId(entry.id)
              }
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setFocusedId((current) => (current === entry.id ? null : current))
              }
            }}
          >
            {renderEntry(
              entry,
              index,
              <div ref={placeholderRef} style={{ height: ESTIMATED_ENTRY_HEIGHT }} />,
              entry.id === previewId ? revealOnMount : undefined
            )}
          </div>
        ]
      })}
      {tail > 0 ? <div aria-hidden style={{ height: tail }} /> : null}
    </div>
  )
}

/** Before each rendered row, the height of the rows skipped since the previous one; then the rest. */
export function flowSpacers(
  rows: readonly { start: number; end: number }[],
  totalSize: number
): { gaps: number[]; tail: number } {
  const gaps: number[] = []
  let end = 0
  for (const row of rows) {
    gaps.push(Math.max(0, row.start - end))
    end = row.end
  }
  return { gaps, tail: Math.max(0, totalSize - end) }
}
