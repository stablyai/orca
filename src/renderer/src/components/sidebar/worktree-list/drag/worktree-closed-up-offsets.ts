import { useMemo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { LineageRowProjection } from '../listing/lineage-row-projection'
import { getNaturalWorktreeKeys } from '../listing/natural-worktree-keys'
import type { WorktreeItemRow } from '../listing/renderable-rows'
import {
  getStickyHeaderRowProps,
  getWorktreeVirtualRowTransform,
  WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP,
  type StickyPushRange
} from '../viewport/virtual-rows'
import type { DraggedWorktreeCopies } from './dragged-worktree-copies'
import {
  expandDraggedWorktreeIdsForVisibleLineage,
  type WorktreeDragGroup
} from './worktree-manual-order'
import type { WorktreeSidebarDragRect } from './worktree-sidebar-drag-autoscroll'
import type { WorktreeSidebarDragGrab } from './worktree-sidebar-drag-geometry'
import type { WorktreeDragUnitGroup } from './worktree-drag-units'
import { EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS } from './row-state'
import {
  buildWorktreeDragPreviewOffsets,
  buildWorktreeLayoutMetrics,
  type WorktreeDragPreviewRect
} from './worktree-drag-preview-offsets'

export function collectWorktreeLineageDragRows(rows: readonly HostSectionRow[]): {
  worktreeId: string
  hostId: WorktreeItemRow['worktree']['hostId']
  depth: number
}[] {
  let naturalDragWorktreeKeys: Set<string> | undefined
  const lineageRows: {
    worktreeId: string
    hostId: WorktreeItemRow['worktree']['hostId']
    depth: number
  }[] = []
  for (const row of rows) {
    if (row.type !== 'item') {
      continue
    }
    if (row.sectionKey === PINNED_GROUP_KEY) {
      naturalDragWorktreeKeys ??= getNaturalWorktreeKeys(rows)
      if (naturalDragWorktreeKeys.has(getWorktreeHostIdentity(row.worktree))) {
        continue
      }
    }
    lineageRows.push({
      worktreeId: row.worktree.id,
      hostId: row.worktree.hostId,
      depth: row.depth
    })
  }
  return lineageRows
}

const EMPTY_DRAGGED_SUBTREE_RANGES: readonly { start: number; end: number }[] = []

export function useDraggedSubtreeRangesForIdentities(
  projection: LineageRowProjection,
  identities: readonly string[]
): readonly { start: number; end: number }[] {
  return useMemo(() => {
    if (identities.length === 0) {
      return EMPTY_DRAGGED_SUBTREE_RANGES
    }
    const ranges: { start: number; end: number }[] = []
    for (const identity of identities) {
      const occurrences = projection.occurrencesByIdentity.get(identity)
      if (!occurrences?.length) {
        continue
      }
      for (const start of occurrences) {
        ranges.push({ start, end: projection.frames[start].end })
      }
    }
    return ranges.length > 0 ? ranges : EMPTY_DRAGGED_SUBTREE_RANGES
  }, [projection, identities])
}

export function expandReorderDraggedCopiesForRows(
  rows: readonly HostSectionRow[],
  copies: DraggedWorktreeCopies
): DraggedWorktreeCopies {
  return expandDraggedWorktreeIdsForVisibleLineage(
    collectWorktreeLineageDragRows(rows).map((row) => ({
      worktreeId: composeWorktreeHostIdentity(row.hostId, row.worktreeId),
      depth: row.depth
    })),
    copies.map((copy) => composeWorktreeHostIdentity(copy.hostId, copy.id))
  ).map((identity) => ({
    id: getWorktreeIdFromHostIdentity(identity),
    hostId: getExecutionHostIdFromWorktreeHostIdentity(identity)
  }))
}

export function selectReorderUnitDraggedKeys(
  unitGroups: readonly WorktreeDragUnitGroup[],
  sourceGroupKey: string,
  reorderDraggedKeys: readonly string[]
): readonly string[] {
  const group = unitGroups.find((candidate) => candidate.key === sourceGroupKey)
  if (!group) {
    return reorderDraggedKeys
  }
  const unitKeys = new Set(group.worktreeIds)
  const filtered = reorderDraggedKeys.filter((key) => unitKeys.has(key))
  return filtered.length > 0 ? filtered : reorderDraggedKeys
}

export function getShiftedStickyHeaderRowProps(
  item: Pick<VirtualItem, 'start' | 'size'>,
  pinned: boolean,
  push: StickyPushRange | null,
  previewOffset = 0
) {
  const props = getStickyHeaderRowProps(item, pinned, push)
  return !pinned && previewOffset !== 0
    ? { ...props, style: { transform: getWorktreeVirtualRowTransform(item.start, previewOffset) } }
    : props
}

export function selectSourceGroupLiftedKeys(
  groups: readonly WorktreeDragGroup[],
  sourceGroupKey: string,
  reorderDraggedKeys: readonly string[],
  draggingWorktreeId: string
): readonly string[] {
  const group = groups.find((candidate) => candidate.key === sourceGroupKey)
  if (!group) {
    return [draggingWorktreeId]
  }
  const groupKeys = new Set(group.worktreeIds)
  const filtered = reorderDraggedKeys.filter((key) => groupKeys.has(key))
  return filtered.length > 0 ? filtered : [draggingWorktreeId]
}

export type WorktreeClosedUpHitRects = {
  rects: WorktreeDragPreviewRect[]
  isFirstInGroup: boolean
  isLastInGroup: boolean
}

/** Closed-up reference rects (followers removed, grabbed slot kept) so hit-testing matches where rows visually sit. */
export function buildWorktreeClosedUpHitRects(args: {
  groupIds: readonly string[]
  draggedIds: readonly string[]
  draggingWorktreeId?: string | null
  draggedPreviewHeight?: number | null
  fallbackGap?: number
  scrollTop?: number
  rects: readonly WorktreeDragPreviewRect[]
}): WorktreeClosedUpHitRects | null {
  const metrics = buildWorktreeLayoutMetrics(args)
  if (metrics.draggedSet.size <= 1 || !metrics.placeholderId) {
    return null
  }
  const indexById = new Map<string, number>()
  args.groupIds.forEach((id, index) => indexById.set(id, index))
  const withoutFollowers = args.groupIds.filter(
    (id) => id === metrics.placeholderId || !metrics.draggedSet.has(id)
  )
  const hitRects: WorktreeDragPreviewRect[] = []
  let nextTop = metrics.baseTop
  for (const id of withoutFollowers) {
    const height = metrics.getHeight(id)
    const stride = metrics.getStride(id)
    if (metrics.rectById.has(id) || id === metrics.placeholderId) {
      const groupIndex = indexById.get(id)
      if (groupIndex !== undefined) {
        hitRects.push({ worktreeId: id, groupIndex, top: nextTop, bottom: nextTop + height })
      }
    }
    nextTop += stride
  }
  if (hitRects.length === 0) {
    return null
  }
  return {
    rects: hitRects,
    isFirstInGroup: hitRects[0]!.worktreeId === withoutFollowers[0],
    isLastInGroup: hitRects.at(-1)!.worktreeId === withoutFollowers.at(-1)
  }
}

export function computeWorktreeClosedUpOffsetsForGroups(args: {
  unitGroups: readonly WorktreeDragUnitGroup[]
  getRects: (
    group: string,
    retained: readonly string[],
    draggingWorktreeId: string | null
  ) => WorktreeSidebarDragRect[]
  scrollTop: number
  liftedKeys: readonly string[]
  draggingWorktreeId: string | null
  grab: WorktreeSidebarDragGrab | null
  withSourceGapGroupKey?: string | null
}): { offsets: ReadonlyMap<string, number>; trailingOffset: number } {
  const { liftedKeys, draggingWorktreeId, grab, withSourceGapGroupKey } = args
  if (liftedKeys.length <= 1) {
    return { offsets: EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS, trailingOffset: 0 }
  }
  const liftedSet = new Set(liftedKeys)
  const merged = new Map<string, number>()
  let sourceTrailingOffset = 0
  for (const group of args.unitGroups) {
    const groupLifted = group.worktreeIds.filter((id) => liftedSet.has(id))
    if (groupLifted.length === 0) {
      continue
    }
    const activeIndex =
      withSourceGapGroupKey === group.key && draggingWorktreeId
        ? group.worktreeIds.indexOf(draggingWorktreeId)
        : -1
    const { offsets, trailingOffset } = buildWorktreeDragPreviewOffsets({
      groupIds: group.worktreeIds,
      draggedIds: groupLifted,
      draggingWorktreeId,
      draggedPreviewHeight: grab?.height,
      fallbackGap: WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP,
      scrollTop: args.scrollTop,
      dropIndex: activeIndex >= 0 ? activeIndex : null,
      collapseSingleWhenNoGap: true,
      rects: args.getRects(group.key, groupLifted, draggingWorktreeId)
    })
    if (
      withSourceGapGroupKey
        ? group.key === withSourceGapGroupKey
        : draggingWorktreeId !== null && group.worktreeIds.includes(draggingWorktreeId)
    ) {
      sourceTrailingOffset = trailingOffset
    }
    for (const [id, offset] of offsets) {
      merged.set(id, offset)
    }
  }
  return {
    offsets: merged.size > 0 ? merged : EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS,
    trailingOffset: sourceTrailingOffset
  }
}
