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
import { cn } from '@/lib/class-names'
import {
  getLiftableRowKey,
  isLiftedRowKey,
  NO_LIFTED_ROWS,
  useLiftedRowsScroll
} from '@/lib/list-interaction/lifted-virtual-rows'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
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
import { MINIMAL_BOT_ROW_HEIGHT, useMinimalBotRows } from './BotMinimalRowParts'
import type { BotListDrag } from '../ordering/use-bot-multi-drag'
import { findBotsRevealElement } from '../bots-sidebar-reveal-dom'

const CLASSIC_ROW_HEIGHT = 48
const PINNED_GAP = 12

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

/** Heights measured in one style are wrong in the other, and rows out of view keep theirs. Measures
 *  them again and keeps the top row in place. `carry` takes each row's old height, less what the
 *  row itself lost, so an unfolded bot keeps its lines' height until it is measured. */
function useRowHeightChange(
  virtualizer: ReturnType<typeof useSidebarRowsVirtualizer<Element>>['virtualizer'],
  rowHeight: number,
  rowsRef: React.RefObject<HTMLDivElement | null>,
  carry: (heights: ReadonlyMap<React.Key, number>) => void
): void {
  const measuredFor = useRef(rowHeight)
  const kept = useRef<{ index: number; within: number } | null>(null)
  useLayoutEffect(() => {
    const oldHeight = measuredFor.current
    if (oldHeight === rowHeight && !kept.current) {
      return
    }
    const list = sidebarList(rowsRef.current)
    if (!list || !rowsRef.current) {
      return
    }
    // What sits above the rows, such as the Pinned header.
    const above =
      rowsRef.current.getBoundingClientRect().top -
      list.getBoundingClientRect().top +
      list.scrollTop
    if (oldHeight !== rowHeight) {
      measuredFor.current = rowHeight
      // The browser may have clamped scrollTop already; the virtualizer still has the old one.
      const offset = (virtualizer.scrollOffset ?? 0) - above
      const top = offset > 0 ? virtualizer.getVirtualItemForOffset(offset) : undefined
      if (top) {
        const within = offset - top.start
        const inRow = Math.min(within, oldHeight)
        // Only the row itself changes height; what is unfolded under it does not.
        kept.current = {
          index: top.index,
          within: (inRow * rowHeight) / oldHeight + within - inRow
        }
      }
      carry(
        new Map(
          virtualizer.measurementsCache.map(({ key, size }) => [key, size + rowHeight - oldHeight])
        )
      )
      virtualizer.measure()
      return
    }
    const row = kept.current && virtualizer.measurementsCache[kept.current.index]
    if (row && kept.current) {
      list.scrollTop = above + row.start + kept.current.within
    }
    kept.current = null
  })
}

type RenderEntry<Entry> = (
  entry: Entry,
  index: number,
  fallback: ReactNode,
  previewRef?: RefCallback<HTMLDivElement>
) => ReactNode

// Keep the entry's handlers and menus when only the virtual window moves.
function VirtualEntry<Entry>({
  entry,
  index,
  height,
  renderEntry,
  placeholderRef,
  previewRef
}: {
  entry: Entry
  index: number
  /** Its placeholder's, while the row loads. */
  height: number
  renderEntry: RenderEntry<Entry>
  placeholderRef: RefCallback<HTMLDivElement>
  previewRef?: RefCallback<HTMLDivElement>
}) {
  return renderEntry(entry, index, <div ref={placeholderRef} style={{ height }} />, previewRef)
}

export function BotSidebarVirtualRows<
  Entry extends { id: string; kind?: 'bot' | 'group' | 'folder' }
>({
  entries,
  getPendingEntry,
  draggingId,
  drag,
  revealId,
  previewId,
  gapBefore,
  renderEntry
}: {
  entries: readonly Entry[]
  /** The first row after Pinned. */
  gapBefore?: number
  getPendingEntry?: () => Promise<unknown> | null
  draggingId: string | null
  /** Set while several rows are dragged. */
  drag?: BotListDrag
  revealId: string | undefined
  previewId?: string
  renderEntry: RenderEntry<Entry>
}): React.JSX.Element {
  const placeholderRef = useLoadingPlaceholder(getPendingEntry)
  const rowHeight = useMinimalBotRows() ? MINIMAL_BOT_ROW_HEIGHT : CLASSIC_ROW_HEIGHT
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
  const lifted = drag?.lifted ?? NO_LIFTED_ROWS
  const getItemKey = useCallback(
    (index: number) => getLiftableRowKey(entries[index]!.id, lifted),
    [entries, lifted]
  )
  const carriedHeights = useRef<ReadonlyMap<React.Key, number>>(new Map())
  const { virtualizer, totalSize, virtualRows } = useSidebarRowsVirtualizer<Element>({
    count: entries.length,
    getScrollElement: getList,
    getItemKey,
    estimateSize: (index) =>
      lifted.get(entries[index]!.id) ?? carriedHeights.current.get(getItemKey(index)) ?? rowHeight,
    initialRect: { width: 0, height: rowHeight },
    overscan: 6,
    rangeExtractor,
    observeElementRect: observeListRect,
    observeElementOffset: observeListOffset,
    measureElement: measureVirtualRowRetainingHiddenSize
  })
  useRowHeightChange(virtualizer, rowHeight, rowsRef, (heights) => {
    carriedHeights.current = heights
  })
  useLiftedRowsScroll({
    lifted,
    virtualizer,
    getContent: () => rowsRef.current,
    getRowKey: (index) => entries[index]!.id,
    estimateSize: () => rowHeight
  })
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
  const gap =
    drag && draggingId !== null ? findDropGap(virtualizer, indexById, draggingId, drag) : null
  return (
    <div ref={rowsRef} data-bot-rows="" className={cn('shrink-0', drag && 'relative')}>
      {gap ? (
        <WorktreeSidebarDropIndicator
          y={gap.top + 2}
          className={drag?.indented ? 'left-6' : undefined}
        />
      ) : null}
      {/* flatMap, not map: nested arrays would key rows by window position and remount them on scroll. */}
      {virtualRows.flatMap(({ key, index }, position) => {
        const entry = entries[index]!
        const spacer = gaps[position]!
        const inHand = isLiftedRowKey(key)
        if (inHand && entry.id !== draggingId) {
          return spacer > 0 ? (
            <div key={`gap:${key}`} aria-hidden style={{ height: spacer }} />
          ) : null
        }
        const shift = gap?.shiftOf(index) ?? 0
        const transform = shift ? `translateY(${shift}px)` : undefined
        const paddingTop = index > 0 && index === gapBefore && !inHand ? PINNED_GAP : undefined
        return [
          spacer > 0 ? <div key={`gap:${key}`} aria-hidden style={{ height: spacer }} /> : null,
          <div
            key={entry.id}
            ref={virtualizer.measureElement}
            data-index={index}
            data-bot-row={entry.id}
            className={
              cn(
                // The grabbed row stays mounted: it holds the pointer capture.
                inHand && 'h-0 overflow-hidden',
                drag && 'transition-transform duration-150 ease-out'
              ) || undefined
            }
            // Inline, so a drag can leave the gap out without asking for layout.
            style={transform || paddingTop ? { paddingTop, transform } : undefined}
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
            <VirtualEntry
              entry={entry}
              index={index}
              height={rowHeight}
              renderEntry={renderEntry}
              placeholderRef={placeholderRef}
              previewRef={entry.id === previewId ? revealOnMount : undefined}
            />
          </div>
        ]
      })}
      {tail > 0 ? <div aria-hidden style={{ height: tail }} /> : null}
    </div>
  )
}

/** The grabbed row's slot, moved to where the group lands: its top, and how far each row slides for it. */
function findDropGap(
  {
    measurementsCache: rows
  }: { measurementsCache: readonly { start: number; end: number; size: number }[] },
  indexById: ReadonlyMap<string, number>,
  draggingId: string,
  { slot, grabbedStays }: BotListDrag
): { top: number; shiftOf: (index: number) => number } | null {
  const from = indexById.get(draggingId)
  const source = from === undefined ? undefined : rows[from]
  if (slot === null || from === undefined || !source) {
    return null
  }
  // A pin that stays put leaves no space for the others to close.
  const size = grabbedStays ? 0 : source.size
  const down = slot > from
  return {
    top: (rows[slot]?.start ?? rows.at(-1)!.end) - (down ? size : 0),
    shiftOf: (index) =>
      down && index > from && index < slot
        ? -size
        : !down && index >= slot && index < from
          ? size
          : 0
  }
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
