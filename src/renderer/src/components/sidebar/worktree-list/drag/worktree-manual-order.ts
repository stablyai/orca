import {
  buildSparseManualOrderUpdates,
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

/** A pinned card can also be listed in its project group, where its one rank must fit both orders. */
function hasRepeatedIds(ids: readonly string[]): boolean {
  return new Set(ids).size !== ids.length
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
  const orderedIds: string[] = []
  let reorderedSourceIds: readonly string[] = []
  let changed = false

  const sourceIds = new Set(
    args.groups.find((group) => group.key === args.sourceGroupKey)?.worktreeIds
  )
  for (const group of args.groups) {
    const ids =
      group.key === args.sourceGroupKey
        ? moveWorktreeIdsWithinGroup(group.worktreeIds, args.draggedIds, args.dropIndex)
        : [...group.worktreeIds]
    if (group.key === args.sourceGroupKey) {
      reorderedSourceIds = ids
      changed ||= !arraysEqual(ids, group.worktreeIds)
    }
    appendWorktreeIds(orderedIds, ids)
  }

  // Cards dragged along from other groups keep their place, so their ranks stay too.
  const movedIds = args.draggedIds.filter((id) => sourceIds.has(id))
  if (!changed) {
    return { changed, orderedIds, updates: new Map() }
  }
  if (hasRepeatedIds(orderedIds)) {
    return { changed, ...buildOverlappingGroupUpdates({ ...args, reorderedSourceIds, movedIds }) }
  }

  return {
    changed,
    orderedIds,
    updates: buildSparseManualOrderUpdates({
      orderedIds,
      movedIds,
      rankByWorktreeId: args.rankByWorktreeId,
      allWorktreeIds: args.allWorktreeIds,
      now: args.now
    })
  }
}

/** One rank serves every copy, so the moved cards are ranked between their neighbors in the source group. */
function buildOverlappingGroupUpdates(args: {
  groups: readonly WorktreeDragGroup[]
  now: number
  rankByWorktreeId?: ReadonlyMap<string, number>
  allWorktreeIds: readonly string[]
  reorderedSourceIds: readonly string[]
  movedIds: readonly string[]
}): {
  orderedIds: string[]
  updates: Map<string, WorktreeManualOrderUpdate>
} {
  const { reorderedSourceIds, rankByWorktreeId } = args
  const moved = new Set(args.movedIds)
  // Pinned is listed first, so the last copy of a card is the one in its own group.
  const visibleIds = [
    ...new Set(args.groups.flatMap((group) => group.worktreeIds).toReversed())
  ].toReversed()
  const shownIds = visibleIds.filter((id) => !moved.has(id))
  const firstMovedIndex = reorderedSourceIds.findIndex((id) => moved.has(id))
  const beforeId = reorderedSourceIds[firstMovedIndex - 1]
  const afterId = reorderedSourceIds.find((id, index) => index > firstMovedIndex && !moved.has(id))
  insertWorktreeIds(
    shownIds,
    beforeId === undefined ? shownIds.indexOf(afterId!) : shownIds.indexOf(beforeId) + 1,
    reorderedSourceIds.filter((id) => moved.has(id))
  )
  const orderedIds = mergeVisibleOrderIntoKnownOrder(shownIds, reorderedSourceIds)
  const lowerId =
    beforeId !== undefined && afterId === undefined
      ? findNextLowerRankedId(rankByWorktreeId, beforeId, moved)
      : undefined
  return {
    orderedIds,
    updates: buildSparseManualOrderUpdates({
      orderedIds: lowerId === undefined ? reorderedSourceIds : [...reorderedSourceIds, lowerId],
      movedIds: args.movedIds,
      rankByWorktreeId,
      allWorktreeIds: args.allWorktreeIds,
      fallbackOrder: () => mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, orderedIds),
      now: args.now
    })
  }
}

/** Bounds a drop at the end of a group, so the cards do not fall past unrelated cards in their other group. */
function findNextLowerRankedId(
  rankByWorktreeId: ReadonlyMap<string, number> | undefined,
  beforeId: string,
  moved: ReadonlySet<string>
): string | undefined {
  // A denser gap would force a full reindex.
  const ceiling = (rankByWorktreeId?.get(beforeId) ?? Number.NaN) - moved.size
  let lowerId: string | undefined
  let lowerRank = Number.NEGATIVE_INFINITY
  for (const [id, rank] of rankByWorktreeId ?? []) {
    if (!moved.has(id) && rank < ceiling && rank > lowerRank) {
      lowerId = id
      lowerRank = rank
    }
  }
  return lowerId
}

export function buildManualOrderUpdatesForGroupDrop(args: {
  groups: readonly WorktreeDragGroup[]
  targetGroupKey: string
  /** The dragged row's group; its order wins over a pinned copy listed earlier. */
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
  const overlapping = hasRepeatedIds(args.groups.flatMap((group) => group.worktreeIds))
  const sourceGroup = overlapping
    ? args.groups.find((group) => group.key === args.sourceGroupKey)
    : undefined
  for (const group of sourceGroup ? [sourceGroup, ...args.groups] : args.groups) {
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

  const visibleIds: string[] = []
  let targetIds: string[] = []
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
      targetIds = ids
    } else {
      ids = group.worktreeIds.filter((id) => !draggedSet.has(id))
    }

    if (!arraysEqual(ids, group.worktreeIds)) {
      changed = true
    }
    appendWorktreeIds(visibleIds, ids)
  }
  // Another group's pinned copies cannot bound the target lane.
  const orderedIds = overlapping ? targetIds : visibleIds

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
