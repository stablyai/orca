import type { BrowserSplitFocusEligibility } from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'

const EPSILON = 1e-6

export type TabGroupFocusDirection = 'left' | 'right'

export type ResolveHorizontalTabGroupInput = {
  layout: TabGroupLayoutNode | null | undefined
  groups: readonly Pick<TabGroup, 'id'>[]
  activeGroupId: string | null | undefined
  direction: TabGroupFocusDirection
}

type LeafRect = {
  groupId: string
  left: number
  right: number
  top: number
  bottom: number
}

export function pruneLiveLayout(
  node: TabGroupLayoutNode | null | undefined,
  liveGroupIds: ReadonlySet<string>
): TabGroupLayoutNode | null {
  if (!node) {
    return null
  }
  if (node.type === 'leaf') {
    return liveGroupIds.has(node.groupId) ? node : null
  }
  const first = pruneLiveLayout(node.first, liveGroupIds)
  const second = pruneLiveLayout(node.second, liveGroupIds)
  if (!first) {
    return second
  }
  if (!second) {
    return first
  }
  return { ...node, first, second }
}

export function hasHorizontalSplit(node: TabGroupLayoutNode | null): boolean {
  if (!node || node.type === 'leaf') {
    return false
  }
  return (
    node.direction === 'horizontal' ||
    hasHorizontalSplit(node.first) ||
    hasHorizontalSplit(node.second)
  )
}

function collectLeafRects(
  node: TabGroupLayoutNode,
  rect: Omit<LeafRect, 'groupId'>,
  out: LeafRect[]
): void {
  if (node.type === 'leaf') {
    out.push({ groupId: node.groupId, ...rect })
    return
  }
  const rawRatio = typeof node.ratio === 'number' && Number.isFinite(node.ratio) ? node.ratio : 0.5
  const ratio = Math.min(0.95, Math.max(0.05, rawRatio))
  if (node.direction === 'horizontal') {
    const mid = rect.left + (rect.right - rect.left) * ratio
    collectLeafRects(node.first, { ...rect, right: mid }, out)
    collectLeafRects(node.second, { ...rect, left: mid }, out)
    return
  }
  const mid = rect.top + (rect.bottom - rect.top) * ratio
  collectLeafRects(node.first, { ...rect, bottom: mid }, out)
  collectLeafRects(node.second, { ...rect, top: mid }, out)
}

function verticalOverlap(a: LeafRect, b: LeafRect): number {
  return Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
}

function verticalCenter(rect: LeafRect): number {
  return (rect.top + rect.bottom) / 2
}

/** Resolve the nearest split group visually to the left or right; stops at the outer edge. */
export function resolveHorizontalTabGroupId({
  layout,
  groups,
  activeGroupId,
  direction
}: ResolveHorizontalTabGroupInput): string | null {
  const liveGroupIds = new Set(groups.map((group) => group.id))
  if (liveGroupIds.size < 2) {
    return null
  }
  const pruned = pruneLiveLayout(layout, liveGroupIds)
  if (!pruned) {
    return null
  }
  const leafRects: LeafRect[] = []
  collectLeafRects(pruned, { left: 0, right: 1, top: 0, bottom: 1 }, leafRects)
  if (leafRects.length < 2) {
    return null
  }

  const current = activeGroupId
    ? leafRects.find((entry) => entry.groupId === activeGroupId)
    : undefined
  if (!current) {
    const sorted = [...leafRects].sort((a, b) => {
      const edgeDiff = direction === 'left' ? a.left - b.left : b.right - a.right
      if (Math.abs(edgeDiff) > EPSILON) {
        return edgeDiff
      }
      return a.top - b.top
    })
    return sorted[0]?.groupId ?? null
  }

  const candidates = leafRects.filter((candidate) =>
    direction === 'left'
      ? candidate.right <= current.left + EPSILON
      : candidate.left >= current.right - EPSILON
  )
  if (candidates.length === 0) {
    return null
  }

  const currentCenterY = verticalCenter(current)
  candidates.sort((a, b) => {
    const gapA = direction === 'left' ? current.left - a.right : a.left - current.right
    const gapB = direction === 'left' ? current.left - b.right : b.left - current.right
    if (Math.abs(gapA - gapB) > EPSILON) {
      return gapA - gapB
    }
    const overlapDiff = verticalOverlap(current, b) - verticalOverlap(current, a)
    if (Math.abs(overlapDiff) > EPSILON) {
      return overlapDiff
    }
    const centerDiff =
      Math.abs(verticalCenter(a) - currentCenterY) - Math.abs(verticalCenter(b) - currentCenterY)
    if (Math.abs(centerDiff) > EPSILON) {
      return centerDiff
    }
    return a.top - b.top
  })

  return candidates[0]?.groupId ?? null
}

export function resolveHorizontalSplitFocusEligibility({
  layout,
  groups,
  activeGroupId
}: Omit<ResolveHorizontalTabGroupInput, 'direction'>): BrowserSplitFocusEligibility {
  const liveGroupIds = new Set(groups.map((group) => group.id))
  if (liveGroupIds.size < 2) {
    return { hasHorizontalSplit: false, canFocusLeft: false, canFocusRight: false }
  }
  const pruned = pruneLiveLayout(layout, liveGroupIds)
  if (!hasHorizontalSplit(pruned)) {
    return { hasHorizontalSplit: false, canFocusLeft: false, canFocusRight: false }
  }
  return {
    hasHorizontalSplit: true,
    canFocusLeft:
      resolveHorizontalTabGroupId({
        layout: pruned,
        groups,
        activeGroupId,
        direction: 'left'
      }) !== null,
    canFocusRight:
      resolveHorizontalTabGroupId({
        layout: pruned,
        groups,
        activeGroupId,
        direction: 'right'
      }) !== null
  }
}
