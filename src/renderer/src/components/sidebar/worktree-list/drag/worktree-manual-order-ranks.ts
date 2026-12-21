export type WorktreeManualOrderUpdate = {
  manualOrder: number
}

const MANUAL_ORDER_STRIDE = 1000

export function buildFallbackManualOrderUpdates(
  orderedIds: readonly string[],
  now: number
): Map<string, WorktreeManualOrderUpdate> {
  const updates = new Map<string, WorktreeManualOrderUpdate>()
  for (let index = 0; index < orderedIds.length; index++) {
    updates.set(orderedIds[index]!, { manualOrder: now - index * MANUAL_ORDER_STRIDE })
  }
  return updates
}

export function mergeVisibleOrderIntoKnownOrder(
  knownIds: readonly string[],
  visibleOrder: readonly string[]
): string[] {
  const uniqueKnownIds = [...new Set(knownIds)]
  const knownSet = new Set(uniqueKnownIds)
  const uniqueVisibleOrder = [...new Set(visibleOrder)]
  const knownVisibleOrder = uniqueVisibleOrder.filter((id) => knownSet.has(id))
  const visibleSet = new Set(knownVisibleOrder)

  const merged: string[] = []
  let visibleIndex = 0
  for (const id of uniqueKnownIds) {
    if (visibleSet.has(id)) {
      merged.push(knownVisibleOrder[visibleIndex] ?? id)
      visibleIndex++
      continue
    }
    merged.push(id)
  }
  merged.push(...uniqueVisibleOrder.filter((id) => !knownSet.has(id)))
  return merged
}

function getManualOrderRank(
  rankByWorktreeId: ReadonlyMap<string, number>,
  worktreeId: string | undefined
): number | null {
  if (!worktreeId) {
    return null
  }
  const rank = rankByWorktreeId.get(worktreeId)
  return typeof rank === 'number' && Number.isFinite(rank) ? rank : null
}

export function buildSparseManualOrderUpdates(args: {
  orderedIds: readonly string[]
  fallbackOrderedIds?: readonly string[]
  movedIds: readonly string[]
  rankByWorktreeId?: ReadonlyMap<string, number>
  /** Current order of every known row, including filtered/collapsed rows. */
  allWorktreeIds: readonly string[]
  now: number
}): Map<string, WorktreeManualOrderUpdate> {
  const movedSet = new Set(args.movedIds)
  const orderedMovedIds = args.orderedIds.filter((id) => movedSet.has(id))
  const fallbackVisibleOrder = args.fallbackOrderedIds ?? args.orderedIds
  if (orderedMovedIds.length === 0) {
    return new Map()
  }
  if (!args.rankByWorktreeId) {
    return buildFallbackManualOrderUpdates(
      mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, fallbackVisibleOrder),
      args.now
    )
  }

  // Materialize all known rows once if any lacks a durable rank; later drags can use sparse updates.
  if (args.allWorktreeIds.some((id) => getManualOrderRank(args.rankByWorktreeId!, id) === null)) {
    return buildFallbackManualOrderUpdates(
      mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, fallbackVisibleOrder),
      args.now
    )
  }

  const firstMovedIndex = args.orderedIds.findIndex((id) => movedSet.has(id))
  const lastMovedIndex = args.orderedIds.findLastIndex((id) => movedSet.has(id))
  if (
    firstMovedIndex !== -1 &&
    args.orderedIds.slice(firstMovedIndex, lastMovedIndex + 1).some((id) => !movedSet.has(id))
  ) {
    return buildFallbackManualOrderUpdates(
      mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, fallbackVisibleOrder),
      args.now
    )
  }
  const beforeId = args.orderedIds.slice(0, firstMovedIndex).findLast((id) => !movedSet.has(id))
  const afterId = args.orderedIds.slice(lastMovedIndex + 1).find((id) => !movedSet.has(id))
  const beforeRank = getManualOrderRank(args.rankByWorktreeId, beforeId)
  const afterRank = getManualOrderRank(args.rankByWorktreeId, afterId)
  const nextRanks: number[] = []

  if (beforeId !== undefined && beforeRank === null) {
    return buildFallbackManualOrderUpdates(
      mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, fallbackVisibleOrder),
      args.now
    )
  }
  if (afterId !== undefined && afterRank === null) {
    return buildFallbackManualOrderUpdates(
      mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, fallbackVisibleOrder),
      args.now
    )
  }

  if (beforeRank === null && afterRank === null) {
    for (let index = 0; index < orderedMovedIds.length; index++) {
      nextRanks.push(args.now - index * MANUAL_ORDER_STRIDE)
    }
  } else if (beforeRank === null) {
    const start = Math.max(args.now, afterRank! + orderedMovedIds.length * MANUAL_ORDER_STRIDE)
    for (let index = 0; index < orderedMovedIds.length; index++) {
      nextRanks.push(start - index * MANUAL_ORDER_STRIDE)
    }
  } else if (afterRank === null) {
    for (let index = 0; index < orderedMovedIds.length; index++) {
      nextRanks.push(beforeRank - (index + 1) * MANUAL_ORDER_STRIDE)
    }
  } else {
    const gap = beforeRank - afterRank
    // Repeated sparse inserts can exhaust numeric gaps; reindex only when the gap is too dense.
    if (gap <= orderedMovedIds.length) {
      return buildFallbackManualOrderUpdates(
        mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, fallbackVisibleOrder),
        args.now
      )
    }
    const step = gap / (orderedMovedIds.length + 1)
    for (let index = 0; index < orderedMovedIds.length; index++) {
      nextRanks.push(beforeRank - step * (index + 1))
    }
  }

  const updates = new Map<string, WorktreeManualOrderUpdate>()
  orderedMovedIds.forEach((id, index) => {
    const manualOrder = nextRanks[index]
    if (manualOrder !== undefined && Number.isFinite(manualOrder)) {
      updates.set(id, { manualOrder })
    }
  })
  return updates
}

export function mergeVisibleGroupOrders(args: {
  groups: readonly { key: string; worktreeIds: readonly string[] }[]
  sourceGroupKey: string
  reorderedSourceIds: readonly string[]
  draggedIds: readonly string[]
}): string[] {
  const appearanceIndex = new Map<string, number>()
  const nodes: string[] = []
  const groupOrders = args.groups.map((group) => {
    const ids = [
      ...new Set(group.key === args.sourceGroupKey ? args.reorderedSourceIds : group.worktreeIds)
    ]
    for (const id of ids) {
      if (!appearanceIndex.has(id)) {
        appearanceIndex.set(id, nodes.length)
        nodes.push(id)
      }
    }
    return { key: group.key, ids }
  })

  const adj = new Map<string, Set<string>>(nodes.map((id) => [id, new Set()]))
  const inDegree = new Map<string, number>(nodes.map((id) => [id, 0]))
  const canReach = (from: string, target: string): boolean => {
    const visited = new Set<string>()
    const stack = [from]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (cur === target) {
        return true
      }
      if (visited.has(cur)) {
        continue
      }
      visited.add(cur)
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          stack.push(next)
        }
      }
    }
    return false
  }
  const addEdges = (ids: readonly string[]) => {
    for (let i = 0; i + 1 < ids.length; i += 1) {
      const u = ids[i]!
      const v = ids[i + 1]!
      if (u !== v && !adj.get(u)!.has(v) && !canReach(v, u)) {
        adj.get(u)!.add(v)
        inDegree.set(v, (inDegree.get(v) ?? 0) + 1)
      }
    }
  }

  addEdges(groupOrders.find((entry) => entry.key === args.sourceGroupKey)?.ids ?? [])
  const draggedSet = new Set(args.draggedIds)
  for (const entry of groupOrders) {
    if (entry.key !== args.sourceGroupKey) {
      addEdges(entry.ids.filter((id) => !draggedSet.has(id)))
    }
  }
  for (const entry of groupOrders) {
    if (entry.key !== args.sourceGroupKey) {
      addEdges(entry.ids)
    }
  }

  const ready = nodes.filter((id) => (inDegree.get(id) ?? 0) === 0)
  const orderedIds: string[] = []
  while (ready.length > 0) {
    let bestIdx = 0
    for (let i = 1; i < ready.length; i += 1) {
      if ((appearanceIndex.get(ready[i]!) ?? 0) < (appearanceIndex.get(ready[bestIdx]!) ?? 0)) {
        bestIdx = i
      }
    }
    const [current] = ready.splice(bestIdx, 1)
    orderedIds.push(current!)
    for (const next of adj.get(current!) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, deg)
      if (deg === 0) {
        ready.push(next)
      }
    }
  }
  return orderedIds
}
