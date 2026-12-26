import { defaultRangeExtractor } from '@tanstack/react-virtual'
import type { Range, VirtualItem } from '@tanstack/react-virtual'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { RenderRow } from '../listing/render-row'
import {
  GROUP_HEADER_ROW_HEIGHT,
  HOST_HEADER_ROW_HEIGHT,
  getActiveStickyHeaderIndex,
  getHostStickyIndexes,
  getPinnedStickyIndexes,
  getPreviousStickyHeaderIndex,
  getVirtualRowTransform
} from './sticky-header-tiers'

export {
  GROUP_HEADER_ROW_HEIGHT,
  HOST_HEADER_ROW_HEIGHT,
  HOST_STICKY_PINNED_HEIGHT,
  PINNED_STICKY_PINNED_HEIGHT,
  WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP,
  getActiveStickyHeaderIndex,
  getActiveStickyIndexesForScroll,
  getPinnedStickyIndexes,
  getPreviousStickyHeaderIndex,
  getStickyHeaderRowProps,
  getStickyHeaderTopOffset,
  getVirtualRowTransform,
  isPinnedHeaderRow,
  type ActiveStickyIndexes,
  type StickyPushRange
} from './sticky-header-tiers'

const SECONDARY_GROUP_HEADER_TOP_MARGIN = 4
const IMPORTED_WORKTREES_LINE_ROW_HEIGHT = 36
const PENDING_CREATION_ROW_HEIGHT = 56
const FOLDER_WORKSPACE_ROW_HEIGHT = 64
const PROJECT_WINDOW_MARKER_ROW_HEIGHT = 36

export function shouldUseHeaderTopSpacing(args: {
  rows: readonly RenderRow[]
  index: number
  firstHeaderIndex: number
}): boolean {
  const previousRenderRow = args.rows[args.index - 1]
  const followsCollapsedPinnedHeader =
    previousRenderRow?.type === 'header' && previousRenderRow.key === PINNED_GROUP_KEY
  return args.index !== args.firstHeaderIndex && !followsCollapsedPinnedHeader
}

export function estimateRenderRowSize(
  rows: readonly RenderRow[],
  index: number,
  firstHeaderIndex: number,
  _activeStickyHeaderIndex: number | null
): number {
  const row = rows[index]
  if (row?.type === 'host-header') {
    return (
      HOST_HEADER_ROW_HEIGHT +
      6 +
      (shouldUseHeaderTopSpacing({
        rows,
        index,
        firstHeaderIndex
      })
        ? SECONDARY_GROUP_HEADER_TOP_MARGIN
        : 0)
    )
  }
  if (row?.type === 'header') {
    return (
      GROUP_HEADER_ROW_HEIGHT +
      6 +
      (shouldUseHeaderTopSpacing({
        rows,
        index,
        firstHeaderIndex
      })
        ? SECONDARY_GROUP_HEADER_TOP_MARGIN
        : 0)
    )
  }
  if (row?.type === 'imported-worktrees-card' || row?.type === 'new-external-worktrees-inbox') {
    return IMPORTED_WORKTREES_LINE_ROW_HEIGHT + 6
  }
  if (row?.type === 'pending-creation') {
    return PENDING_CREATION_ROW_HEIGHT + 6
  }
  if (row?.type === 'folder-workspace') {
    return FOLDER_WORKSPACE_ROW_HEIGHT
  }
  if (row?.type === 'project-window-marker') {
    return PROJECT_WINDOW_MARKER_ROW_HEIGHT
  }
  return 116
}

export function getVirtualRowIndex(element: Element): number | null {
  const index = Number.parseInt(element.getAttribute('data-index') ?? '', 10)
  return Number.isNaN(index) ? null : index
}

export function getVirtualRowKey(element: Element): string | null {
  return element.getAttribute('data-worktree-virtual-row-key')
}

export function getWorktreeVirtualRowTransform(start: number, previewOffset: number): string {
  const base = getVirtualRowTransform(start)
  return previewOffset === 0 ? base : `${base} translateY(${previewOffset}px)`
}

type VirtualRowElementCache<TElement extends Element> = {
  elementsCache: Map<unknown, TElement>
  measureElement: (node: TElement | null) => void
}

export function pruneStaleVirtualRowElementCache<TElement extends Element>({
  activeRowKeys,
  virtualizer
}: {
  activeRowKeys: Pick<ReadonlySet<string>, 'has'>
  virtualizer: VirtualRowElementCache<TElement>
}): void {
  virtualizer.measureElement(null)
  for (const [key, element] of virtualizer.elementsCache) {
    const rowKey = String(key)
    if (activeRowKeys.has(rowKey) || element.isConnected) {
      continue
    }
    // Drop disconnected measured nodes after TanStack cleanup so their React fibers cannot retain old card scopes.
    virtualizer.elementsCache.delete(key)
  }
}

export function getStickyHeaderIndexes(rows: readonly RenderRow[]): number[] {
  const indexes: number[] = []
  rows.forEach((row, index) => {
    // Pin top-level project groups rather than nested repo headers.
    if (
      row.type === 'host-header' ||
      (row.type === 'header' && (row.projectGroupDepth ?? 0) === 0)
    ) {
      indexes.push(index)
    }
  })
  return indexes
}

export function extractWorktreeVirtualRowIndexes(args: {
  range: Range
  stickyHeaderIndexes: readonly number[]
  rows?: readonly RenderRow[]
}): number[] {
  const active = getActiveStickyHeaderIndex(args.stickyHeaderIndexes, args.range.startIndex)
  if (active === null) {
    return defaultRangeExtractor(args.range)
  }

  const previous = getPreviousStickyHeaderIndex(args.stickyHeaderIndexes, active)
  // Keep the pinned host and pinned section mounted even when they are far above the visible range.
  const hostIndexes = args.rows ? getHostStickyIndexes(args.rows, args.stickyHeaderIndexes) : []
  const host = getActiveStickyHeaderIndex(hostIndexes, args.range.startIndex)
  const pinnedIndexes = args.rows ? getPinnedStickyIndexes(args.rows, args.stickyHeaderIndexes) : []
  const pinned = getActiveStickyHeaderIndex(pinnedIndexes, args.range.startIndex)
  const required = [active, previous, host, pinned].filter(
    (index): index is number => index !== null
  )
  const indexes = new Set([...required, ...defaultRangeExtractor(args.range)])
  return [...indexes].sort((left, right) => left - right)
}

export function getActiveStickyHeaderIndexForScroll(args: {
  rangeStartIndex: number
  scrollOffset: number
  stickyHeaderIndexes: readonly number[]
  virtualItems: readonly VirtualItem[]
}): number | null {
  const candidateIndex = getActiveStickyHeaderIndex(args.stickyHeaderIndexes, args.rangeStartIndex)
  if (candidateIndex === null) {
    return null
  }

  const candidate = args.virtualItems.find((item) => item.index === candidateIndex)
  // Pin as the header reaches the top; waiting for its spacer would leave the previous header covering it.
  if (!candidate || args.scrollOffset >= candidate.start) {
    return candidateIndex
  }

  return getPreviousStickyHeaderIndex(args.stickyHeaderIndexes, candidateIndex) ?? candidateIndex
}
