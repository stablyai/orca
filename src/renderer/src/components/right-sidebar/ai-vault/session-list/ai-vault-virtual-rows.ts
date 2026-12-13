import { defaultRangeExtractor } from '@tanstack/react-virtual'
import type { Range } from '@tanstack/react-virtual'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getActiveStickyHeaderIndex,
  getPreviousStickyHeaderIndex
} from '../../../sidebar/worktree-list/viewport/virtual-rows'
import type {
  AiVaultLabeledSessionGroup,
  AiVaultSessionListGroup
} from './ai-vault-session-filters'

export type AiVaultListRow =
  | { type: 'group'; group: AiVaultLabeledSessionGroup }
  | { type: 'session'; groupKey: string; session: AiVaultSession }

export function buildVaultListRows(
  groups: readonly AiVaultSessionListGroup[],
  collapsedGroups: ReadonlySet<string>
): AiVaultListRow[] {
  const rows: AiVaultListRow[] = []
  for (const sessionGroup of groups) {
    const label = sessionGroup.label
    if (label !== null) {
      rows.push({ type: 'group', group: { ...sessionGroup, label } })
    }
    if (label === null || !collapsedGroups.has(sessionGroup.key)) {
      for (const session of sessionGroup.sessions) {
        rows.push({ type: 'session', groupKey: sessionGroup.key, session })
      }
    }
  }
  return rows
}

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
  getTotalSize?: () => number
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

function stickyHeaderPositionAtOffset(
  measurements: readonly { start: number }[],
  stickyHeaderIndexes: readonly number[],
  offset: number
): number {
  for (let i = stickyHeaderIndexes.length - 1; i >= 0; i--) {
    const headerIndex = stickyHeaderIndexes[i]
    const measurement = measurements[headerIndex]
    if (measurement && measurement.start <= offset) {
      return i
    }
  }
  return -1
}

/** Bound a pinned header to its section track ([current.start, nextHeader.start ?? totalSize]) so it pushes up naturally. */
export function getVaultStickyHeaderTrackHeight(
  virtualizer: Pick<VaultRowScrollTarget, 'measurementsCache'> & { getTotalSize: () => number },
  stickyHeaderIndexes: readonly number[],
  headerIndex: number | null
): number | undefined {
  if (headerIndex === null) {
    return undefined
  }
  const current = virtualizer.measurementsCache[headerIndex]
  if (!current) {
    return undefined
  }
  const position = stickyHeaderIndexes.indexOf(headerIndex)
  const nextHeaderIndex = position !== -1 ? (stickyHeaderIndexes[position + 1] ?? null) : null
  const trackEnd =
    nextHeaderIndex !== null
      ? (virtualizer.measurementsCache[nextHeaderIndex]?.start ?? virtualizer.getTotalSize())
      : virtualizer.getTotalSize()
  return Math.max(0, trackEnd - current.start)
}

/** Document-Y bottom edge of the active sticky header after bounding it to its section track. */
export function getVaultStickyOcclusionBottom(args: {
  measurements: readonly { start: number; end: number; size: number }[]
  stickyHeaderIndexes: readonly number[]
  scrollOffset: number
  totalSize?: number
}): number {
  const { measurements, stickyHeaderIndexes, scrollOffset } = args
  const activePosition = stickyHeaderPositionAtOffset(
    measurements,
    stickyHeaderIndexes,
    scrollOffset
  )
  if (activePosition < 0) {
    return scrollOffset
  }
  const activeHeader = measurements[stickyHeaderIndexes[activePosition]]
  if (!activeHeader) {
    return scrollOffset
  }
  const nextHeaderIndex = stickyHeaderIndexes[activePosition + 1] ?? null
  const fallbackTotalSize = args.totalSize ?? measurements.at(-1)?.end ?? 0
  const trackEnd =
    nextHeaderIndex !== null
      ? (measurements[nextHeaderIndex]?.start ?? fallbackTotalSize)
      : fallbackTotalSize
  const headerBottom = Math.min(
    scrollOffset + activeHeader.size,
    Math.max(activeHeader.end, trackEnd)
  )
  return Math.max(scrollOffset, headerBottom)
}

/** Sync scrollPaddingStart to the row's measured sticky header and delegate to scrollToIndex. */
export function scrollVaultRowIntoView(args: {
  virtualizer: VaultRowScrollTarget
  stickyHeaderIndexes: readonly number[]
  index: number
}): void {
  const { virtualizer, stickyHeaderIndexes, index } = args
  const measurements = virtualizer.measurementsCache
  const ownerHeaderIndex = getActiveStickyHeaderIndex(stickyHeaderIndexes, index)
  const ownerHeaderHeight = getVaultStickyHeaderPadding(measurements, ownerHeaderIndex)
  virtualizer.options.scrollPaddingStart = ownerHeaderHeight
  const item = measurements[index]
  const scrollOffset = virtualizer.scrollOffset ?? 0
  const viewportHeight = virtualizer.scrollRect?.height ?? 0
  const totalSize = virtualizer.getTotalSize?.() ?? measurements.at(-1)?.end ?? 0
  const maxScrollOffset = viewportHeight > 0 ? Math.max(0, totalSize - viewportHeight) : 0
  let align: 'auto' | 'start' = 'auto'
  if (item) {
    if (viewportHeight > 0 && item.end >= scrollOffset + viewportHeight) {
      const endOffset = Math.min(maxScrollOffset, Math.max(0, item.end - viewportHeight))
      const occlusionBottom = getVaultStickyOcclusionBottom({
        measurements,
        stickyHeaderIndexes,
        scrollOffset: endOffset,
        totalSize
      })
      if (item.start < occlusionBottom) {
        align = 'start'
      }
    } else {
      const currentOcclusionBottom = getVaultStickyOcclusionBottom({
        measurements,
        stickyHeaderIndexes,
        scrollOffset,
        totalSize
      })
      if (item.start < currentOcclusionBottom) {
        align = 'start'
      }
    }
  }
  virtualizer.scrollToIndex(index, { align })
}
