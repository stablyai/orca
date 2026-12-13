import { defaultRangeExtractor } from '@tanstack/react-virtual'
import type { Range } from '@tanstack/react-virtual'
import {
  getActiveStickyHeaderIndex,
  getPreviousStickyHeaderIndex
} from '../../../sidebar/worktree-list/viewport/virtual-rows'

export const VAULT_GROUP_HEADER_ROW_HEIGHT = 32
export const VAULT_SESSION_ROW_HEIGHT = 98

export type VaultVirtualRow = { type: 'group' | 'session' }

export function getVaultStickyHeaderIndexes(rows: readonly VaultVirtualRow[]): number[] {
  const indexes: number[] = []
  rows.forEach((row, index) => {
    if (row.type === 'group') {
      indexes.push(index)
    }
  })
  return indexes
}

export function extractVaultVirtualRowIndexes(args: {
  range: Range
  stickyHeaderIndexes: readonly number[]
}): number[] {
  const activeStickyHeaderIndex = getActiveStickyHeaderIndex(
    args.stickyHeaderIndexes,
    args.range.startIndex
  )
  if (activeStickyHeaderIndex === null) {
    return defaultRangeExtractor(args.range)
  }

  const previousStickyHeaderIndex = getPreviousStickyHeaderIndex(
    args.stickyHeaderIndexes,
    activeStickyHeaderIndex
  )
  return Array.from(
    new Set([
      activeStickyHeaderIndex,
      ...(previousStickyHeaderIndex === null ? [] : [previousStickyHeaderIndex]),
      ...defaultRangeExtractor(args.range)
    ])
  ).sort((a, b) => a - b)
}

export function getVaultRowKey(
  row:
    | { type: 'group'; group: { key: string } }
    | { type: 'session'; session: { id: string } }
    | undefined,
  index: number
): string {
  if (!row) {
    return `missing:${index}`
  }
  return row.type === 'group' ? `group:${row.group.key}` : `session:${row.session.id}`
}

export type VaultRowScrollTarget = {
  measurementsCache: readonly { start: number; end: number; size: number }[]
  scrollOffset: number | null
  scrollRect: { height: number } | null
  scrollToIndex: (index: number, options?: { align?: 'auto' | 'start' | 'end' }) => void
  scrollToOffset: (offset: number, options?: { align?: 'auto' | 'start' | 'end' }) => void
}

/** Scroll a row into view below its measured sticky header so wrapped headers never cover it. */
export function scrollVaultRowIntoView(args: {
  virtualizer: VaultRowScrollTarget
  stickyHeaderIndexes: readonly number[]
  activeStickyHeaderIndex: number | null
  index: number
}): void {
  const { virtualizer, stickyHeaderIndexes, activeStickyHeaderIndex, index } = args
  const item = virtualizer.measurementsCache[index]
  const viewportHeight = virtualizer.scrollRect?.height ?? 0
  if (!item || viewportHeight <= 0) {
    virtualizer.scrollToIndex(index)
    return
  }
  const scrollOffset = virtualizer.scrollOffset ?? 0
  if (item.end >= scrollOffset + viewportHeight) {
    virtualizer.scrollToIndex(index, { align: 'end' })
    return
  }
  const headerHeight = (headerIndex: number | null): number =>
    headerIndex === null
      ? 0
      : (virtualizer.measurementsCache[headerIndex]?.size ?? VAULT_GROUP_HEADER_ROW_HEIGHT)
  const ownerHeaderHeight = headerHeight(getActiveStickyHeaderIndex(stickyHeaderIndexes, index))
  const pinnedHeaderHeight = Math.max(ownerHeaderHeight, headerHeight(activeStickyHeaderIndex))
  if (item.start < scrollOffset + pinnedHeaderHeight) {
    virtualizer.scrollToOffset(Math.max(0, item.start - ownerHeaderHeight), { align: 'start' })
  }
}
