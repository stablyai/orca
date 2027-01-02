import type { CSSProperties } from 'react'
import { defaultRangeExtractor } from '@tanstack/react-virtual'
import type { Range, VirtualItem } from '@tanstack/react-virtual'
import { PINNED_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import type { RenderRow } from '../listing/render-row'

export const GROUP_HEADER_ROW_HEIGHT = 28
// Why: HostSectionHeader wraps its h-8 (32px) card in pt-1 (4px), so the row is 36px.
export const HOST_HEADER_ROW_HEIGHT = 36
export const WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP = 0
export const SECONDARY_GROUP_HEADER_TOP_MARGIN = 4
const IMPORTED_WORKTREES_LINE_ROW_HEIGHT = 36
const PENDING_CREATION_ROW_HEIGHT = 36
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
  // Threads without a project come before the first heading.
  const followsCard = previousRenderRow?.type === 'folder-workspace'
  return (args.index !== args.firstHeaderIndex || followsCard) && !followsCollapsedPinnedHeader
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

export function getVirtualRowTransform(start: number): string {
  return `translateY(${start}px)`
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

// Keep pinned host height in sync with HostSectionHeader; WorktreeViewport's pt-px puts -top-px at 0 and top-[35px] at 36.
export const HOST_STICKY_PINNED_HEIGHT = HOST_HEADER_ROW_HEIGHT
const STICKY_PIN_TOP_OFFSET = -1

/** Scroll offsets over which the next sticky header pushes a pinned one out of its slot. */
export type StickyPushRange = { start: number; end: number }

export type ActiveStickyIndexes = {
  /** Pinned host card (tier 1), or null outside host sections. */
  hostIndex: number | null
  /** Group header (tier 2) that is pinned, or scrolling into its slot below a pinned host. */
  groupIndex: number | null
  hostPush: StickyPushRange | null
  groupPush: StickyPushRange | null
}

// Why: a scroll-driven animation (main.css) pushes the pinned header out on the compositor, with no per-scroll JS or React render.
export function getStickyHeaderRowProps(
  item: Pick<VirtualItem, 'start' | 'size' | 'end'>,
  pinned: boolean,
  push: StickyPushRange | null,
  /** Lower edge of the lowest pinned header, where rows fade as they pass under it; null when another pins below. */
  pinnedBottom: number | null,
  /** Space above the header in the content flow, so CSS holds it at its own place until it reaches its slot. */
  flowOffset = 0
): Record<`data-worktree-virtual-row-${'start' | 'size'}`, number> & {
  style?: CSSProperties
  'data-worktree-sticky-push'?: ''
  'data-worktree-sticky-fade'?: ''
} {
  const slot = {
    'data-worktree-virtual-row-start': item.start,
    'data-worktree-virtual-row-size': item.size
  }
  if (!pinned) {
    return { ...slot, style: { transform: getVirtualRowTransform(item.start) } }
  }
  const style: CSSProperties & Record<`--${string}`, string> = {
    ...(flowOffset > 0 && { marginTop: flowOffset }),
    ...(push && {
      '--worktree-sticky-push-range': `${push.start}px ${push.end}px`,
      '--worktree-sticky-push': `${push.start - push.end}px`
    }),
    ...(pinnedBottom !== null && {
      '--worktree-sticky-fade-start': `${item.end - pinnedBottom}px`
    })
  }
  return {
    ...slot,
    style,
    ...(push && { 'data-worktree-sticky-push': '' }),
    ...(pinnedBottom !== null && { 'data-worktree-sticky-fade': '' })
  }
}

function getHostStickyIndexes(rows: readonly RenderRow[], sticky: readonly number[]): number[] {
  return sticky.filter((index) => rows[index]?.type === 'host-header')
}

/** Keep the host pinned while groups hand off below it; without hosts, use a single sticky tier. */
export function getActiveStickyIndexesForScroll(args: {
  rows: readonly RenderRow[]
  rangeStartIndex: number
  scrollOffset: number
  stickyHeaderIndexes: readonly number[]
  virtualItems: readonly VirtualItem[]
  firstHeaderIndex?: number
}): ActiveStickyIndexes {
  if (args.stickyHeaderIndexes.length === 0) {
    return { hostIndex: null, groupIndex: null, hostPush: null, groupPush: null }
  }
  const firstHeaderIndex =
    args.firstHeaderIndex ??
    args.rows.findIndex((row) => row.type === 'header' || row.type === 'host-header')
  const getHeaderTopOffset = (index: number): number =>
    shouldUseHeaderTopSpacing({ rows: args.rows, index, firstHeaderIndex })
      ? SECONDARY_GROUP_HEADER_TOP_MARGIN
      : 0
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
          (virtualItemsByIndex.get(index)?.start ?? Number.POSITIVE_INFINITY) +
            getHeaderTopOffset(index) <=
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
    // Hand off once the visible header below any dropped pt-1 reaches its pinned slot.
    if (args.scrollOffset + pinnedOffset >= candidate.start + getHeaderTopOffset(candidateIndex)) {
      return candidateIndex
    }
    const previous = getPreviousStickyHeaderIndex(candidates, candidateIndex)
    if (previous !== null) {
      return previous
    }
    // Measured headers stay in flow until they reach their pinned slot.
    return null
  }

  const hostIndex = resolveWithHandoff(hostIndexes, STICKY_PIN_TOP_OFFSET, true)

  const hostPosition = hostIndex === null ? -1 : hostIndexes.indexOf(hostIndex)
  const nextHostIndex =
    hostPosition >= 0 ? (hostIndexes[hostPosition + 1] ?? Number.POSITIVE_INFINITY) : null
  const groupIndexes = args.stickyHeaderIndexes.filter((index) => {
    if (args.rows[index]?.type !== 'header') {
      return false
    }
    // Only groups inside the current pinned host’s section may pin beneath it.
    if (hostIndex !== null) {
      return index > hostIndex && index < (nextHostIndex ?? Number.POSITIVE_INFINITY)
    }
    return true
  })
  const reachedGroupIndex = resolveWithHandoff(
    groupIndexes,
    (hostIndex !== null ? HOST_STICKY_PINNED_HEIGHT : 0) + STICKY_PIN_TOP_OFFSET,
    false
  )
  const isEmptyGroup = (index: number) =>
    args.rows[index]?.type === 'header' && args.stickyHeaderIndexes.includes(index + 1)
  // A heading with no rows of its own has nothing to label; pinned, it would only cover the next heading.
  let groupIndex = reachedGroupIndex
  if (reachedGroupIndex !== null && isEmptyGroup(reachedGroupIndex)) {
    const next = reachedGroupIndex + 1
    // Under a host the next heading reaches its slot before a range render can pin it, so hand over now.
    groupIndex =
      hostIndex !== null && args.rows[next]?.type === 'header' && !isEmptyGroup(next) ? next : null
  }
  // Not nextHostIndex: a global group above the first host pins with no host, and that host still pushes it.
  const nextStickyAfterGroup =
    groupIndex === null
      ? undefined
      : args.stickyHeaderIndexes[args.stickyHeaderIndexes.indexOf(groupIndex) + 1]

  // An incoming host (z-30) paints over the pinned headers, leaving a strip of the outgoing label above it.
  // Incoming groups slide under the pinned tiers instead; pushing for them would expose the incoming group
  // under the host until a range render re-pins it.
  const pushBy = (nextHost: number | null, pinnedBottom: number) => {
    const next = nextHost === null ? undefined : virtualItemsByIndex.get(nextHost)
    return next ? { start: next.start - pinnedBottom, end: next.start } : null
  }
  const hostPush = pushBy(nextHostIndex, HOST_STICKY_PINNED_HEIGHT)
  const groupPush =
    nextStickyAfterGroup !== undefined && args.rows[nextStickyAfterGroup]?.type === 'host-header'
      ? pushBy(
          nextStickyAfterGroup,
          (hostIndex !== null ? HOST_STICKY_PINNED_HEIGHT : 0) + GROUP_HEADER_ROW_HEIGHT
        )
      : null

  return { hostIndex, groupIndex, hostPush, groupPush }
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
  // Keep the pinned host mounted even when it is far above the visible group range.
  const hostIndexes = args.rows ? getHostStickyIndexes(args.rows, args.stickyHeaderIndexes) : []
  const host = getActiveStickyHeaderIndex(hostIndexes, args.range.startIndex)
  const indexes = defaultRangeExtractor(args.range)
  const missing: number[] = []
  // The host is either one of the two sticky headers or earlier than both.
  for (const index of [active, previous, host]) {
    if (index !== null && index < (missing[0] ?? indexes[0] ?? Number.POSITIVE_INFINITY)) {
      missing.unshift(index)
    }
  }
  return missing.length === 0 ? indexes : missing.concat(indexes)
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
