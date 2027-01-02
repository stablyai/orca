import {
  appendWorktreeIds,
  buildOverlappingManualOrderUpdates,
  buildSparseManualOrderUpdates,
  insertWorktreeIds,
  type WorktreeManualOrderUpdate
} from './worktree-manual-order-ranks'

export type WorktreeDragGroup = {
  key: string
  /** Host identities: same-id copies on two hosts are separate cards. */
  worktreeIds: readonly string[]
  /** Host identities rendered at depth > 0 in this group; omitted on flat groups. */
  nestedWorktreeIds?: ReadonlySet<string>
}

type WorktreeDragLineageRow = {
  worktreeId: string
  depth: number
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function expandDraggedWorktreeIdsForVisibleLineage(
  rows: readonly WorktreeDragLineageRow[],
  draggedIds: readonly string[]
): string[] {
  const draggedSet = new Set(draggedIds)
  const expandedSet = new Set(draggedIds)
  const rowIdSet = new Set(rows.map((row) => row.worktreeId))

  let ancestorDepth: number | undefined
  for (const row of rows) {
    const depth = row.depth
    if (ancestorDepth !== undefined && depth <= ancestorDepth) {
      ancestorDepth = undefined
    }
    if (ancestorDepth !== undefined) {
      expandedSet.add(row.worktreeId)
    }
    // Nested selections are already covered; NaN preserves an unterminated legacy scan.
    if (draggedSet.has(row.worktreeId) && (ancestorDepth === undefined || Number.isNaN(depth))) {
      ancestorDepth = depth
    }
  }

  const expandedIds: string[] = []
  for (const row of rows) {
    if (expandedSet.has(row.worktreeId)) {
      expandedIds.push(row.worktreeId)
    }
  }
  for (const id of draggedIds) {
    if (!rowIdSet.has(id)) {
      expandedIds.push(id)
      rowIdSet.add(id)
    }
  }
  return expandedIds
}

export function moveWorktreeIdsWithinGroup(
  groupIds: readonly string[],
  draggedIds: readonly string[],
  dropIndex: number
): string[] {
  if (groupIds.length === 0 || draggedIds.length === 0) {
    return [...groupIds]
  }

  const groupIdSet = new Set(groupIds)
  const draggedSet = new Set<string>()
  const orderedDraggedIds: string[] = []
  for (const id of draggedIds) {
    if (!groupIdSet.has(id) || draggedSet.has(id)) {
      continue
    }
    draggedSet.add(id)
  }
  for (const id of groupIds) {
    if (draggedSet.has(id)) {
      orderedDraggedIds.push(id)
    }
  }
  if (orderedDraggedIds.length === 0) {
    return [...groupIds]
  }

  const boundedDropIndex = Math.max(0, Math.min(groupIds.length, dropIndex))
  let removedBeforeDrop = 0
  for (let i = 0; i < boundedDropIndex; i++) {
    const id = groupIds[i]
    if (id !== undefined && draggedSet.has(id)) {
      removedBeforeDrop++
    }
  }

  const remaining = groupIds.filter((id) => !draggedSet.has(id))
  const insertAt = Math.max(0, Math.min(remaining.length, boundedDropIndex - removedBeforeDrop))
  const next = remaining.slice()
  insertWorktreeIds(next, insertAt, orderedDraggedIds)
  return next
}

function hasRepeatedIds(groups: readonly WorktreeDragGroup[]): boolean {
  if (groups.length < 2) {
    return false
  }
  const seen = new Set<string>()
  for (const group of groups) {
    for (const id of group.worktreeIds) {
      if (seen.has(id)) {
        return true
      }
      seen.add(id)
    }
  }
  return false
}

export function buildManualOrderUpdatesForVisibleGroups(args: {
  groups: readonly WorktreeDragGroup[]
  sourceGroupKey: string
  draggedIds: readonly string[]
  dropIndex: number
  now: number
  rankByWorktreeId?: ReadonlyMap<string, number>
  allWorktreeIds: readonly string[]
}): {
  changed: boolean
  orderedIds: string[]
  updates: Map<string, WorktreeManualOrderUpdate>
} {
  const orderedIds: string[] = []
  let changed = false

  const sourceGroup = args.groups.find((group) => group.key === args.sourceGroupKey)
  let reorderedSourceIds: string[] | undefined
  for (const group of args.groups) {
    const ids =
      group.key === args.sourceGroupKey
        ? moveWorktreeIdsWithinGroup(group.worktreeIds, args.draggedIds, args.dropIndex)
        : [...group.worktreeIds]
    if (group.key === args.sourceGroupKey) {
      reorderedSourceIds = ids
      if (!arraysEqual(ids, group.worktreeIds)) {
        changed = true
      }
    }
    appendWorktreeIds(orderedIds, ids)
  }

  if (!changed || !sourceGroup || !reorderedSourceIds) {
    return { changed: false, orderedIds, updates: new Map() }
  }

  const sourceIds = new Set(sourceGroup.worktreeIds)
  // Cards dragged along from other groups keep their place, so their ranks stay too.
  const movedIds = args.draggedIds.filter((id) => sourceIds.has(id))
  return {
    changed,
    orderedIds,
    updates: hasRepeatedIds(args.groups)
      ? buildOverlappingManualOrderUpdates({
          groups: args.groups,
          priorityGroup: sourceGroup,
          reorderedPriorityIds: reorderedSourceIds,
          movedSet: new Set(movedIds),
          rankByWorktreeId: args.rankByWorktreeId,
          allWorktreeIds: args.allWorktreeIds,
          now: args.now
        })
      : buildSparseManualOrderUpdates({
          orderedIds,
          movedIds,
          rankByWorktreeId: args.rankByWorktreeId,
          allWorktreeIds: args.allWorktreeIds,
          now: args.now
        })
  }
}

export function buildManualOrderUpdatesForGroupDrop(args: {
  groups: readonly WorktreeDragGroup[]
  targetGroupKey: string
  draggedIds: readonly string[]
  dropIndex: number
  now: number
  rankByWorktreeId?: ReadonlyMap<string, number>
  allWorktreeIds: readonly string[]
}): {
  changed: boolean
  orderedIds: string[]
  updates: Map<string, WorktreeManualOrderUpdate>
} {
  const draggedSet = new Set(args.draggedIds)
  const seenDragged = new Set<string>()
  const orderedDraggedIds: string[] = []
  for (const group of args.groups) {
    for (const id of group.worktreeIds) {
      if (draggedSet.has(id) && !seenDragged.has(id)) {
        seenDragged.add(id)
        orderedDraggedIds.push(id)
      }
    }
  }
  if (orderedDraggedIds.length === 0) {
    return {
      changed: false,
      orderedIds: args.groups.flatMap((group) => group.worktreeIds),
      updates: new Map()
    }
  }

  const orderedIds: string[] = []
  let changed = false
  let targetGroup: WorktreeDragGroup | undefined
  let reorderedTargetIds: string[] | undefined
  for (const group of args.groups) {
    let ids: string[]
    if (group.key === args.targetGroupKey) {
      targetGroup = group
      const boundedDropIndex = Math.max(0, Math.min(group.worktreeIds.length, args.dropIndex))
      let removedBeforeDrop = 0
      for (let index = 0; index < boundedDropIndex; index++) {
        const id = group.worktreeIds[index]
        if (id !== undefined && draggedSet.has(id)) {
          removedBeforeDrop++
        }
      }
      ids = group.worktreeIds.filter((id) => !draggedSet.has(id))
      insertWorktreeIds(
        ids,
        Math.max(0, Math.min(ids.length, boundedDropIndex - removedBeforeDrop)),
        orderedDraggedIds
      )
      reorderedTargetIds = ids
      if (!arraysEqual(ids, group.worktreeIds)) {
        changed = true
      }
    } else {
      ids = group.worktreeIds.filter((id) => !draggedSet.has(id))
    }

    appendWorktreeIds(orderedIds, ids)
  }

  if (!changed || !targetGroup || !reorderedTargetIds) {
    return { changed: false, orderedIds, updates: new Map() }
  }
  return {
    changed,
    orderedIds,
    updates: hasRepeatedIds(args.groups)
      ? buildOverlappingManualOrderUpdates({
          groups: args.groups,
          priorityGroup: targetGroup,
          reorderedPriorityIds: reorderedTargetIds,
          movedSet: seenDragged,
          rankByWorktreeId: args.rankByWorktreeId,
          allWorktreeIds: args.allWorktreeIds,
          now: args.now
        })
      : buildSparseManualOrderUpdates({
          orderedIds,
          movedIds: orderedDraggedIds,
          rankByWorktreeId: args.rankByWorktreeId,
          allWorktreeIds: args.allWorktreeIds,
          now: args.now
        })
  }
}

export function shouldWriteManualOrderForGroupDrop(args: {
  sortBy: string
  sourceGroupKeys: readonly string[]
  targetGroupKey: string
}): boolean {
  if (args.sortBy === 'manual') {
    return true
  }
  return (
    args.sourceGroupKeys.length > 0 &&
    args.sourceGroupKeys.every((sourceGroupKey) => sourceGroupKey === args.targetGroupKey)
  )
}
