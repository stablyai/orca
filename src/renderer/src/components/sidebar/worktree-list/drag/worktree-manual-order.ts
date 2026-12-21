import {
  buildFallbackManualOrderUpdates,
  buildSparseManualOrderUpdates,
  mergeVisibleGroupOrders,
  mergeVisibleOrderIntoKnownOrder,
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

function rankAfterManualOrderUpdates(
  worktreeId: string,
  updates: ReadonlyMap<string, WorktreeManualOrderUpdate>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): number | null {
  const updated = updates.get(worktreeId)?.manualOrder
  if (typeof updated === 'number' && Number.isFinite(updated)) {
    return updated
  }
  const rank = rankByWorktreeId?.get(worktreeId)
  return typeof rank === 'number' && Number.isFinite(rank) ? rank : null
}

function manualOrderUpdatesPreserveGroupOrders(
  groups: readonly { worktreeIds: readonly string[] }[],
  orderedIds: readonly string[],
  updates: ReadonlyMap<string, WorktreeManualOrderUpdate>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): boolean {
  for (const group of groups) {
    const members = new Set(group.worktreeIds)
    const intended = orderedIds.filter((id) => members.has(id))
    let previousRank = Number.POSITIVE_INFINITY
    const seen = new Set<string>()
    for (const id of intended) {
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      const rank = rankAfterManualOrderUpdates(id, updates, rankByWorktreeId)
      if (rank === null || !(rank < previousRank)) {
        return false
      }
      previousRank = rank
    }
    for (const id of members) {
      if (!seen.has(id)) {
        return false
      }
    }
  }
  return true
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

  const updates = buildSparseManualOrderUpdates({
    orderedIds,
    fallbackOrderedIds: orderedIds,
    movedIds: args.draggedIds,
    rankByWorktreeId: args.rankByWorktreeId,
    allWorktreeIds: args.allWorktreeIds,
    now: args.now
  })
  if (
    manualOrderUpdatesPreserveGroupOrders(args.groups, orderedIds, updates, args.rankByWorktreeId)
  ) {
    return { changed, orderedIds, updates }
  }
  return {
    changed,
    orderedIds,
    updates: buildFallbackManualOrderUpdates(
      mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, orderedIds),
      args.now
    )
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
  const draggedSet = new Set<string>()
  for (const id of args.draggedIds) {
    draggedSet.add(id)
  }

  const orderedDraggedIds: string[] = []
  for (const group of args.groups) {
    for (const id of group.worktreeIds) {
      if (draggedSet.has(id) && !orderedDraggedIds.includes(id)) {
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
    } else {
      ids = group.worktreeIds.filter((id) => !draggedSet.has(id))
    }

    if (!arraysEqual(ids, group.worktreeIds)) {
      changed = true
    }
    appendWorktreeIds(orderedIds, ids)
  }

  if (!changed) {
    return { changed, orderedIds, updates: new Map() }
  }
  return {
    changed,
    orderedIds,
    updates: buildSparseManualOrderUpdates({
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
