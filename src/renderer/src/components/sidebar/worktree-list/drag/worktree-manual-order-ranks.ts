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

function mergeVisibleOrderIntoKnownOrder(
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
  movedIds: readonly string[]
  rankByWorktreeId?: ReadonlyMap<string, number>
  /** Current order of every known row, including filtered/collapsed rows. */
  allWorktreeIds: readonly string[]
  /** Order for a full reindex when `orderedIds` alone cannot describe every group. */
  fallbackOrder?: () => readonly string[]
  now: number
}): Map<string, WorktreeManualOrderUpdate> {
  const reindex = () =>
    buildFallbackManualOrderUpdates(
      args.fallbackOrder?.() ??
        mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, args.orderedIds),
      args.now
    )
  const movedSet = new Set(args.movedIds)
  const orderedMovedIds = args.orderedIds.filter((id) => movedSet.has(id))
  if (orderedMovedIds.length === 0) {
    return new Map()
  }
  if (!args.rankByWorktreeId) {
    return reindex()
  }

  // Materialize all known rows once if any lacks a durable rank; later drags can use sparse updates.
  if (args.allWorktreeIds.some((id) => getManualOrderRank(args.rankByWorktreeId!, id) === null)) {
    return reindex()
  }

  const firstMovedIndex = args.orderedIds.findIndex((id) => movedSet.has(id))
  const lastMovedIndex = args.orderedIds.findLastIndex((id) => movedSet.has(id))
  if (args.orderedIds.slice(firstMovedIndex, lastMovedIndex).some((id) => !movedSet.has(id))) {
    return reindex()
  }
  const beforeId = args.orderedIds.slice(0, firstMovedIndex).findLast((id) => !movedSet.has(id))
  const afterId = args.orderedIds.slice(lastMovedIndex + 1).find((id) => !movedSet.has(id))
  const beforeRank = getManualOrderRank(args.rankByWorktreeId, beforeId)
  const afterRank = getManualOrderRank(args.rankByWorktreeId, afterId)
  const nextRanks: number[] = []

  if (beforeId !== undefined && beforeRank === null) {
    return reindex()
  }
  if (afterId !== undefined && afterRank === null) {
    return reindex()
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
      return reindex()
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

export function manualOrderUpdatesPreserveGroupOrders(
  groups: readonly { worktreeIds: readonly string[] }[],
  orderedIds: readonly string[],
  updates: ReadonlyMap<string, WorktreeManualOrderUpdate>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): boolean {
  const nextRanks = new Map(rankByWorktreeId)
  for (const [id, { manualOrder }] of updates) {
    nextRanks.set(id, manualOrder)
  }
  return groups.every((group) => {
    const members = new Set(group.worktreeIds)
    let previousRank = Number.POSITIVE_INFINITY
    return orderedIds
      .filter((id) => members.has(id))
      .every((id) => {
        const rank = getManualOrderRank(nextRanks, id)
        const descends = rank !== null && rank < previousRank
        previousRank = rank ?? previousRank
        return descends
      })
  })
}

/** One order for groups that share cards: the dropped order wins, then every order without the dragged cards. */
export function mergeVisibleGroupOrders(args: {
  groups: readonly { key: string; worktreeIds: readonly string[] }[]
  sourceGroupKey: string
  reorderedSourceIds: readonly string[]
  draggedIds: readonly string[]
  knownIds?: readonly string[]
}): string[] {
  const sourceIds = [...new Set(args.reorderedSourceIds)]
  const otherOrders = args.groups
    .filter((group) => group.key !== args.sourceGroupKey)
    .map((group) => [...new Set(group.worktreeIds)])
  const knownIds = [...new Set(args.knownIds)]
  const nodes = [
    ...new Set([
      ...args.groups.flatMap((group) =>
        group.key === args.sourceGroupKey ? sourceIds : group.worktreeIds
      ),
      ...knownIds
    ])
  ]
  const followers = new Map<string, Set<string>>(nodes.map((id) => [id, new Set()]))
  const dragged = new Set(args.draggedIds)
  const withoutDragged = (ids: readonly string[]) => ids.filter((id) => !dragged.has(id))

  addCompatibleOrders(followers, [sourceIds])
  addCompatibleOrders(followers, otherOrders.map(withoutDragged))
  addCompatibleOrders(followers, [withoutDragged(knownIds)])
  addCompatibleOrders(followers, otherOrders)
  addCompatibleOrders(followers, [knownIds])
  const listedIndex = new Map(nodes.map((id, index) => [id, index]))
  return topologicalOrder(followers, (ready) => {
    let first = 0
    for (let index = 1; index < ready.length; index += 1) {
      if (listedIndex.get(ready[index]!)! < listedIndex.get(ready[first]!)!) {
        first = index
      }
    }
    return ready.splice(first, 1)[0]!
  })
}

/** Adds each neighbor pair unless it contradicts an earlier one. */
function addCompatibleOrders(
  followers: ReadonlyMap<string, Set<string>>,
  orders: readonly (readonly string[])[]
): void {
  const added: [Set<string>, string, string][] = []
  for (const ids of orders) {
    for (let index = 0; index + 1 < ids.length; index += 1) {
      const next = followers.get(ids[index]!)!
      const follower = ids[index + 1]!
      if (!next.has(follower)) {
        next.add(follower)
        added.push([next, ids[index]!, follower])
      }
    }
  }
  // A per-pair cycle search is quadratic, so only a contradicting batch pays for it.
  const acyclic = topologicalOrder(followers, (ready) => ready.pop()!).length === followers.size
  if (acyclic) {
    return
  }
  for (const [next, , follower] of added) {
    next.delete(follower)
  }
  for (const [next, id, follower] of added) {
    if (!canReach(followers, follower, id)) {
      next.add(follower)
    }
  }
}

function canReach(
  followers: ReadonlyMap<string, ReadonlySet<string>>,
  from: string,
  target: string
): boolean {
  const visited = new Set([from])
  // Set iteration also visits members added while it runs.
  for (const id of visited) {
    if (id === target) {
      return true
    }
    for (const next of followers.get(id) ?? []) {
      visited.add(next)
    }
  }
  return false
}

/** Ids on a cycle are left out. */
function topologicalOrder(
  followers: ReadonlyMap<string, ReadonlySet<string>>,
  takeReady: (ready: string[]) => string
): string[] {
  const waitingOn = new Map<string, number>()
  for (const next of followers.values()) {
    for (const id of next) {
      waitingOn.set(id, (waitingOn.get(id) ?? 0) + 1)
    }
  }
  const ready = [...followers.keys()].filter((id) => !waitingOn.has(id))
  const ordered: string[] = []
  while (ready.length > 0) {
    const id = takeReady(ready)
    ordered.push(id)
    for (const next of followers.get(id)!) {
      const remaining = waitingOn.get(next)! - 1
      waitingOn.set(next, remaining)
      if (remaining === 0) {
        ready.push(next)
      }
    }
  }
  return ordered
}
