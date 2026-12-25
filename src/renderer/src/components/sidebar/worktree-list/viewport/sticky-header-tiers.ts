import type { CSSProperties } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { RenderRow } from '../listing/render-row'

export const GROUP_HEADER_ROW_HEIGHT = 28
// Why: HostSectionHeader wraps its h-8 (32px) card in pt-1 (4px), so the row is 36px.
export const HOST_HEADER_ROW_HEIGHT = 36
export const WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP = 0
// Keep pinned heights in sync with SectionHeader and HostSectionHeader; sticky tiers overlap by one pixel.
export const PINNED_STICKY_PINNED_HEIGHT = GROUP_HEADER_ROW_HEIGHT
export const HOST_STICKY_PINNED_HEIGHT = HOST_HEADER_ROW_HEIGHT

/** Scroll offsets over which the next sticky header pushes a pinned one out of its slot. */
export type StickyPushRange = { start: number; end: number }

export type ActiveStickyIndexes = {
  /** Pinned section header (tier 1), always at the top while active. */
  pinnedIndex: number | null
  /** Pinned host card (tier 2), offset below Pinned when one is pinned. */
  hostIndex: number | null
  /** Pinned group header (tier 3), offset below Pinned and the host when one is pinned. */
  groupIndex: number | null
  hostPush: StickyPushRange | null
  groupPush: StickyPushRange | null
}

export function getVirtualRowTransform(start: number): string {
  return `translateY(${start}px)`
}

export function isPinnedHeaderRow(row: RenderRow | undefined): boolean {
  return row?.type === 'header' && row.key === PINNED_GROUP_KEY
}

export function getPinnedStickyIndexes(
  rows: readonly RenderRow[],
  sticky: readonly number[]
): number[] {
  return sticky.filter((index) => isPinnedHeaderRow(rows[index]))
}

export function getStickyHeaderTopOffset(args: {
  tier: 'pinned' | 'host' | 'group'
  hasPinnedTier: boolean
  hasHostTier: boolean
}): number {
  if (args.tier === 'pinned') {
    return -1
  }
  const pinnedHeight = args.hasPinnedTier ? PINNED_STICKY_PINNED_HEIGHT : 0
  if (args.tier === 'host') {
    return -1 + pinnedHeight
  }
  return -1 + pinnedHeight + (args.hasHostTier ? HOST_STICKY_PINNED_HEIGHT : 0)
}

// Why: a scroll-driven animation (main.css) pushes the pinned header out on the compositor, with no per-scroll JS or React render.
export function getStickyHeaderRowProps(
  item: Pick<VirtualItem, 'start' | 'size'>,
  pinned: boolean,
  push: StickyPushRange | null
): Record<`data-worktree-virtual-row-${'start' | 'size'}`, number> & {
  style?: CSSProperties
  'data-worktree-sticky-push'?: ''
} {
  const slot = {
    'data-worktree-virtual-row-start': item.start,
    'data-worktree-virtual-row-size': item.size
  }
  if (!pinned) {
    return { ...slot, style: { transform: getVirtualRowTransform(item.start) } }
  }
  if (!push) {
    return slot
  }
  const style: CSSProperties & Record<`--${string}`, string> = {
    '--worktree-sticky-push-range': `${push.start}px ${push.end}px`,
    '--worktree-sticky-push': `${push.start - push.end}px`
  }
  return { ...slot, style, 'data-worktree-sticky-push': '' }
}

export function getHostStickyIndexes(
  rows: readonly RenderRow[],
  sticky: readonly number[]
): number[] {
  return sticky.filter((index) => rows[index]?.type === 'host-header')
}

function getGroupStickyIndexes(rows: readonly RenderRow[], sticky: readonly number[]): number[] {
  return sticky.filter((index) => {
    const row = rows[index]
    return row?.type === 'header' && !isPinnedHeaderRow(row)
  })
}

function getNextHostItem(
  virtualItemsByIndex: ReadonlyMap<number, VirtualItem>,
  nextHost: number | null
): VirtualItem | undefined {
  return nextHost === null ? undefined : virtualItemsByIndex.get(nextHost)
}

/** Keep the host pinned while groups hand off below it; Pinned stays above both tiers. */
export function getActiveStickyIndexesForScroll(args: {
  rows: readonly RenderRow[]
  rangeStartIndex: number
  scrollOffset: number
  stickyHeaderIndexes: readonly number[]
  virtualItems: readonly VirtualItem[]
}): ActiveStickyIndexes {
  if (args.stickyHeaderIndexes.length === 0) {
    return {
      pinnedIndex: null,
      hostIndex: null,
      groupIndex: null,
      hostPush: null,
      groupPush: null
    }
  }
  const pinnedIndexes = getPinnedStickyIndexes(args.rows, args.stickyHeaderIndexes)
  const hostIndexes = getHostStickyIndexes(args.rows, args.stickyHeaderIndexes)
  const virtualItemsByIndex = new Map<number, VirtualItem>()
  for (const item of args.virtualItems) {
    const row = args.rows[item.index]
    if (row?.type === 'host-header' || row?.type === 'header') {
      virtualItemsByIndex.set(item.index, item)
    }
  }

  const resolveWithHandoff = (
    candidates: readonly number[],
    pinnedOffset: number,
    fallbackToCandidate: boolean
  ): number | null => {
    // The group slot can reach a header before the viewport's range start does.
    const candidateIndex =
      candidates.findLast(
        (index) =>
          index <= args.rangeStartIndex ||
          (virtualItemsByIndex.get(index)?.start ?? Number.POSITIVE_INFINITY) <=
            args.scrollOffset + pinnedOffset
      ) ?? null
    if (candidateIndex === null) {
      return null
    }
    const candidate = virtualItemsByIndex.get(candidateIndex)
    if (!candidate) {
      // Reveal may precede mounting; prefer previous measured stickies, and defer group pinning without geometry.
      const previous = getPreviousStickyHeaderIndex(candidates, candidateIndex)
      if (previous !== null) {
        const previousItem = virtualItemsByIndex.get(previous)
        if (previousItem) {
          return previous
        }
      }
      return fallbackToCandidate ? candidateIndex : null
    }
    // Hand off when the incoming header reaches its pinned slot, including any host offset.
    if (args.scrollOffset + pinnedOffset >= candidate.start) {
      return candidateIndex
    }
    const previous = getPreviousStickyHeaderIndex(candidates, candidateIndex)
    if (previous !== null) {
      return previous
    }
    // The first group stays in flow until it reaches its slot; only hosts retain the legacy fallback.
    return fallbackToCandidate ? candidateIndex : null
  }

  // Pinned copies enter their slot only after their flow position reaches the top; activating the
  // first host-scoped copy at scroll 0 would paint it over the host header.
  const pinnedIndex = resolveWithHandoff(pinnedIndexes, 0, false)
  const pinnedSlotHeight = pinnedIndex !== null ? PINNED_STICKY_PINNED_HEIGHT : 0

  const hostIndex = resolveWithHandoff(hostIndexes, pinnedSlotHeight, true)

  const hostPosition = hostIndex === null ? -1 : hostIndexes.indexOf(hostIndex)
  const nextHostIndex =
    hostPosition >= 0 ? (hostIndexes[hostPosition + 1] ?? Number.POSITIVE_INFINITY) : null
  const groupIndexes = getGroupStickyIndexes(args.rows, args.stickyHeaderIndexes).filter(
    (index) => {
      // Only groups inside the current pinned host’s section may pin beneath it.
      if (hostIndex !== null) {
        return index > hostIndex && index < (nextHostIndex ?? Number.POSITIVE_INFINITY)
      }
      return true
    }
  )
  const hostSlotHeight = hostIndex !== null ? HOST_STICKY_PINNED_HEIGHT : 0
  const groupIndex = resolveWithHandoff(
    groupIndexes,
    pinnedSlotHeight + hostSlotHeight,
    hostIndex === null && pinnedIndex === null
  )

  // Incoming hosts take their slot below Pinned, so the outgoing host finishes its push as the next
  // host reaches that slot rather than the viewport top.
  const nextHost = getNextHostItem(virtualItemsByIndex, nextHostIndex)
  const hostPush = nextHost
    ? {
        start: nextHost.start - pinnedSlotHeight - HOST_STICKY_PINNED_HEIGHT,
        end: nextHost.start - pinnedSlotHeight
      }
    : null
  // Not nextHostIndex: a global group above the first host pins with no host, and that host still pushes it.
  const nextStickyAfterGroup =
    groupIndex === null
      ? undefined
      : args.stickyHeaderIndexes[args.stickyHeaderIndexes.indexOf(groupIndex) + 1]
  const nextHostAfterGroup = getNextHostItem(virtualItemsByIndex, nextStickyAfterGroup ?? null)
  // Incoming groups slide under the pinned tiers instead; pushing for them would expose the incoming
  // group under the host until a range render re-pins it.
  const groupPush =
    nextStickyAfterGroup !== undefined &&
    args.rows[nextStickyAfterGroup]?.type === 'host-header' &&
    nextHostAfterGroup
      ? {
          start:
            nextHostAfterGroup.start -
            (pinnedSlotHeight + hostSlotHeight + GROUP_HEADER_ROW_HEIGHT),
          end: nextHostAfterGroup.start - pinnedSlotHeight
        }
      : null

  return { pinnedIndex, hostIndex, groupIndex, hostPush, groupPush }
}

export function getActiveStickyHeaderIndex(
  stickyHeaderIndexes: readonly number[],
  rangeStartIndex: number
): number | null {
  for (let index = stickyHeaderIndexes.length - 1; index >= 0; index--) {
    const headerIndex = stickyHeaderIndexes[index]
    if (headerIndex <= rangeStartIndex) {
      return headerIndex
    }
  }
  return null
}

export function getPreviousStickyHeaderIndex(
  stickyHeaderIndexes: readonly number[],
  headerIndex: number
): number | null {
  const currentPosition = stickyHeaderIndexes.indexOf(headerIndex)
  if (currentPosition <= 0) {
    return null
  }
  return stickyHeaderIndexes[currentPosition - 1] ?? null
}
