import {
  buildFallbackManualOrderUpdates,
  buildSparseManualOrderUpdates,
  manualOrderUpdatesPreserveGroupOrders,
  mergeVisibleGroupOrders,
  type WorktreeManualOrderUpdate
} from './worktree-manual-order-ranks'

export type WorktreeDragGroup = {
  key: string
  /** Host identities: same-id copies on two hosts are separate cards. */
  worktreeIds: readonly string[]
}

export type WorktreeDragLineageRow = {
  worktreeId: string
  depth: number
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function appendWorktreeIds(target: string[], ids: readonly string[]): void {
  // Large workspace fleets can exceed V8’s push(...ids) argument limit.
  for (const id of ids) {
    target.push(id)
  }
}

function insertWorktreeIds(target: string[], index: number, ids: readonly string[]): void {
  const tail = target.splice(index)
  appendWorktreeIds(target, ids)
  appendWorktreeIds(target, tail)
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
  const sourceGroup = args.groups.find((group) => group.key === args.sourceGroupKey)
  const reorderedSourceIds = sourceGroup
    ? moveWorktreeIdsWithinGroup(sourceGroup.worktreeIds, args.draggedIds, args.dropIndex)
    : []
  const changed = sourceGroup ? !arraysEqual(reorderedSourceIds, sourceGroup.worktreeIds) : false
  const orderedIds = mergeVisibleGroupOrders({
    groups: args.groups,
    sourceGroupKey: args.sourceGroupKey,
    reorderedSourceIds,
    draggedIds: args.draggedIds
  })

  if (!changed) {
    return { changed, orderedIds, updates: new Map() }
  }
  return finalizeGroupManualOrderUpdates({
    changed,
    orderedIds,
    sparseOrder: orderedIds,
    draggedIds: args.draggedIds,
    // Cards dragged along from other groups keep their place, so their ranks stay too.
    movedIds: args.draggedIds.filter((id) => sourceGroup?.worktreeIds.includes(id)),
    groups: args.groups,
    sourceGroupKey: args.sourceGroupKey,
    reorderedSourceIds,
    preserveGroups: args.groups,
    preserveOrder: orderedIds,
    rankByWorktreeId: args.rankByWorktreeId,
    allWorktreeIds: args.allWorktreeIds,
    now: args.now
  })
}

function finalizeGroupManualOrderUpdates(args: {
  changed: boolean
  orderedIds: string[]
  sparseOrder: readonly string[]
  draggedIds?: readonly string[]
  movedIds: readonly string[]
  groups: readonly WorktreeDragGroup[]
  sourceGroupKey: string
  reorderedSourceIds: readonly string[]
  preserveGroups: readonly { worktreeIds: readonly string[] }[]
  preserveOrder: readonly string[]
  rankByWorktreeId?: ReadonlyMap<string, number>
  allWorktreeIds: readonly string[]
  now: number
}): {
  changed: boolean
  orderedIds: string[]
  updates: Map<string, WorktreeManualOrderUpdate>
} {
  const fallbackOrder = mergeVisibleGroupOrders({
    groups: args.groups,
    sourceGroupKey: args.sourceGroupKey,
    reorderedSourceIds: args.reorderedSourceIds,
    draggedIds: args.draggedIds ?? args.movedIds,
    knownIds: args.allWorktreeIds
  })
  const updates = buildSparseManualOrderUpdates({
    orderedIds: args.sparseOrder,
    fallbackOrderedIds: fallbackOrder,
    movedIds: args.movedIds,
    rankByWorktreeId: args.rankByWorktreeId,
    allWorktreeIds: args.allWorktreeIds,
    now: args.now
  })
  if (
    manualOrderUpdatesPreserveGroupOrders(
      args.preserveGroups,
      args.preserveOrder,
      updates,
      args.rankByWorktreeId
    )
  ) {
    return { changed: args.changed, orderedIds: args.orderedIds, updates }
  }
  return {
    changed: args.changed,
    orderedIds: args.orderedIds,
    updates: buildFallbackManualOrderUpdates(fallbackOrder, args.now)
  }
}

export function buildManualOrderUpdatesForGroupDrop(args: {
  groups: readonly WorktreeDragGroup[]
  targetGroupKey: string
  /** Recorded drag source. Its occurrence order wins over an earlier duplicate group. */
  sourceGroupKey?: string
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
  const draggedSet = new Set<string>()
  for (const id of args.draggedIds) {
    draggedSet.add(id)
  }

  const orderedDraggedIds: string[] = []
  const considerDraggedIds = (ids: readonly string[]): void => {
    for (const id of ids) {
      if (draggedSet.has(id) && !orderedDraggedIds.includes(id)) {
        orderedDraggedIds.push(id)
      }
    }
  }
  considerDraggedIds(
    args.groups.find((group) => group.key === args.sourceGroupKey)?.worktreeIds ?? []
  )
  for (const group of args.groups) {
    considerDraggedIds(group.worktreeIds)
  }
  if (orderedDraggedIds.length === 0) {
    return {
      changed: false,
      orderedIds: args.groups.flatMap((group) => group.worktreeIds),
      updates: new Map()
    }
  }

  const groupsAfterDrop: WorktreeDragGroup[] = []
  let reorderedTargetIds: string[] = []
  let changed = false
  for (const group of args.groups) {
    let ids: string[]
    if (group.key === args.targetGroupKey) {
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
    } else {
      ids = group.worktreeIds.filter((id) => !draggedSet.has(id))
    }

    if (!arraysEqual(ids, group.worktreeIds)) {
      changed = true
    }
    groupsAfterDrop.push({ key: group.key, worktreeIds: ids })
  }

  const orderedIds = mergeVisibleGroupOrders({
    groups: groupsAfterDrop,
    sourceGroupKey: args.targetGroupKey,
    reorderedSourceIds: reorderedTargetIds,
    draggedIds: orderedDraggedIds
  })

  if (!changed) {
    return { changed, orderedIds, updates: new Map() }
  }
  return finalizeGroupManualOrderUpdates({
    changed,
    orderedIds,
    sparseOrder: reorderedTargetIds,
    movedIds: orderedDraggedIds,
    groups: groupsAfterDrop,
    sourceGroupKey: args.targetGroupKey,
    reorderedSourceIds: reorderedTargetIds,
    preserveGroups: [{ worktreeIds: reorderedTargetIds }],
    preserveOrder: reorderedTargetIds,
    rankByWorktreeId: args.rankByWorktreeId,
    allWorktreeIds: args.allWorktreeIds,
    now: args.now
  })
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
