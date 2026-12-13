import { defaultRangeExtractor } from '@tanstack/react-virtual'
import type { Range } from '@tanstack/react-virtual'
import {
  getActiveStickyHeaderIndex,
  getPreviousStickyHeaderIndex
} from '../../../sidebar/worktree-list/viewport/virtual-rows'

export const VAULT_GROUP_HEADER_ROW_HEIGHT = 32
export const VAULT_SESSION_ROW_HEIGHT = 98
export const VAULT_EXPANDED_SESSION_ROW_ESTIMATED_HEIGHT = 420

export function estimateVaultRowSize(
  row: { type: 'group' } | { type: 'session'; session: { id: string } } | undefined,
  expandedSessionIds: ReadonlySet<string>
): number {
  if (row?.type === 'group') {
    return VAULT_GROUP_HEADER_ROW_HEIGHT
  }
  if (row?.type === 'session' && expandedSessionIds.has(row.session.id)) {
    return VAULT_EXPANDED_SESSION_ROW_ESTIMATED_HEIGHT
  }
  return VAULT_SESSION_ROW_HEIGHT
}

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
  options: { scrollPaddingStart: number }
  measurementsCache: readonly { start: number; end: number; size: number }[]
  scrollOffset: number | null
  scrollRect: { height: number } | null
  scrollToIndex: (index: number, options?: { align?: 'auto' | 'start' | 'end' }) => void
}

export function getVaultStickyHeaderPadding(
  measurements: readonly { size: number }[],
  headerIndex: number | null
): number {
  return headerIndex === null
    ? 0
    : (measurements[headerIndex]?.size ?? VAULT_GROUP_HEADER_ROW_HEIGHT)
}

export function syncVaultStickyScrollPadding(
  virtualizer: Pick<VaultRowScrollTarget, 'options' | 'measurementsCache'>,
  activeStickyHeaderIndex: number | null
): void {
  virtualizer.options.scrollPaddingStart = getVaultStickyHeaderPadding(
    virtualizer.measurementsCache,
    activeStickyHeaderIndex
  )
}

function stickyHeaderAtOffset(
  measurements: readonly { start: number }[],
  stickyHeaderIndexes: readonly number[],
  offset: number
): number | null {
  for (let i = stickyHeaderIndexes.length - 1; i >= 0; i--) {
    const headerIndex = stickyHeaderIndexes[i]
    const measurement = measurements[headerIndex]
    if (measurement && measurement.start <= offset) {
      return headerIndex
    }
  }
  return null
}

/** Sync scrollPaddingStart to the row's measured sticky header and delegate to scrollToIndex. */
export function scrollVaultRowIntoView(args: {
  virtualizer: VaultRowScrollTarget
  stickyHeaderIndexes: readonly number[]
  activeStickyHeaderIndex: number | null
  index: number
}): void {
  const { virtualizer, stickyHeaderIndexes, activeStickyHeaderIndex, index } = args
  const ownerHeaderIndex = getActiveStickyHeaderIndex(stickyHeaderIndexes, index)
  const ownerHeaderHeight = getVaultStickyHeaderPadding(
    virtualizer.measurementsCache,
    ownerHeaderIndex
  )
  const pinnedHeaderHeight = Math.max(
    ownerHeaderHeight,
    getVaultStickyHeaderPadding(virtualizer.measurementsCache, activeStickyHeaderIndex)
  )
  virtualizer.options.scrollPaddingStart = ownerHeaderHeight
  const item = virtualizer.measurementsCache[index]
  const scrollOffset = virtualizer.scrollOffset ?? 0
  const viewportHeight = virtualizer.scrollRect?.height ?? 0
  let align: 'auto' | 'start' = 'auto'
  if (item) {
    if (viewportHeight > 0 && item.end >= scrollOffset + viewportHeight) {
      const endOffset = Math.max(0, item.end - viewportHeight)
      const destHeaderHeight = getVaultStickyHeaderPadding(
        virtualizer.measurementsCache,
        stickyHeaderAtOffset(virtualizer.measurementsCache, stickyHeaderIndexes, endOffset)
      )
      if (item.start < endOffset + destHeaderHeight) {
        align = 'start'
      }
    } else if (
      pinnedHeaderHeight > ownerHeaderHeight &&
      item.start <= scrollOffset + pinnedHeaderHeight
    ) {
      align = 'start'
    }
  }
  virtualizer.scrollToIndex(index, { align })
}
