export type WorktreeManualOrderUpdate = {
  manualOrder: number
}

export type WorktreeManualOrderGroup = {
  key: string
  worktreeIds: readonly string[]
  nestedWorktreeIds?: ReadonlySet<string>
}

const MANUAL_ORDER_STRIDE = 1000

export function appendWorktreeIds(target: string[], ids: readonly string[]): void {
  // Large workspace fleets can exceed V8’s push(...ids) argument limit.
  for (const id of ids) {
    target.push(id)
  }
}

export function insertWorktreeIds(target: string[], index: number, ids: readonly string[]): void {
  const tail = target.splice(index)
  appendWorktreeIds(target, ids)
  appendWorktreeIds(target, tail)
}

function buildFallbackManualOrderUpdates(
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
  movedIds: readonly string[]
  rankByWorktreeId?: ReadonlyMap<string, number>
  /** Current order of every known row, including filtered/collapsed rows. */
  allWorktreeIds: readonly string[]
  now: number
  fallbackOrder?: () => readonly string[]
}): Map<string, WorktreeManualOrderUpdate> {
  const movedSet = new Set(args.movedIds)
  const orderedMovedIds = args.orderedIds.filter((id) => movedSet.has(id))
  if (orderedMovedIds.length === 0) {
    return new Map()
  }
  const fallback = (): Map<string, WorktreeManualOrderUpdate> =>
    buildFallbackManualOrderUpdates(
      args.fallbackOrder
        ? args.fallbackOrder()
        : mergeVisibleOrderIntoKnownOrder(args.allWorktreeIds, args.orderedIds),
      args.now
    )
  if (!args.rankByWorktreeId) {
    return fallback()
  }

  // Materialize all known rows once if any lacks a durable rank; later drags can use sparse updates.
  if (args.allWorktreeIds.some((id) => getManualOrderRank(args.rankByWorktreeId!, id) === null)) {
    return fallback()
  }

  const firstMovedIndex = args.orderedIds.findIndex((id) => movedSet.has(id))
  const lastMovedIndex = args.orderedIds.findLastIndex((id) => movedSet.has(id))
  const beforeId = args.orderedIds.slice(0, firstMovedIndex).findLast((id) => !movedSet.has(id))
  const afterId = args.orderedIds.slice(lastMovedIndex + 1).find((id) => !movedSet.has(id))
  const beforeRank = getManualOrderRank(args.rankByWorktreeId, beforeId)
  const afterRank = getManualOrderRank(args.rankByWorktreeId, afterId)
  const nextRanks: number[] = []

  if (beforeId !== undefined && beforeRank === null) {
    return fallback()
  }
  if (afterId !== undefined && afterRank === null) {
    return fallback()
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
      return fallback()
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

function getStrataSpliceAnchors(args: {
  reorderedIds: readonly string[]
  movedSet: ReadonlySet<string>
  nestedWorktreeIds?: ReadonlySet<string>
}): {
  beforeId: string | undefined
  afterId: string | undefined
  orderedMovedIds: string[]
} {
  const { reorderedIds, movedSet, nestedWorktreeIds } = args
  let firstMovedIndex = -1
  let lastMovedIndex = -1
  const orderedMovedIds: string[] = []
  for (let index = 0; index < reorderedIds.length; index++) {
    const id = reorderedIds[index]!
    if (movedSet.has(id)) {
      if (firstMovedIndex < 0) {
        firstMovedIndex = index
      }
      lastMovedIndex = index
      orderedMovedIds.push(id)
    }
  }
  if (orderedMovedIds.length === 0) {
    return { beforeId: undefined, afterId: undefined, orderedMovedIds }
  }

  const leftNeighbor = firstMovedIndex > 0 ? reorderedIds[firstMovedIndex - 1] : undefined
  const rightNeighbor =
    lastMovedIndex < reorderedIds.length - 1 ? reorderedIds[lastMovedIndex + 1] : undefined
  if (
    nestedWorktreeIds &&
    nestedWorktreeIds.has(orderedMovedIds[0]!) &&
    ((leftNeighbor !== undefined && nestedWorktreeIds.has(leftNeighbor)) ||
      (rightNeighbor !== undefined && nestedWorktreeIds.has(rightNeighbor)))
  ) {
    return {
      beforeId:
        leftNeighbor !== undefined &&
        nestedWorktreeIds.has(leftNeighbor) &&
        !movedSet.has(leftNeighbor)
          ? leftNeighbor
          : undefined,
      afterId:
        rightNeighbor !== undefined &&
        nestedWorktreeIds.has(rightNeighbor) &&
        !movedSet.has(rightNeighbor)
          ? rightNeighbor
          : undefined,
      orderedMovedIds
    }
  }

  let beforeId: string | undefined
  for (let index = firstMovedIndex - 1; index >= 0; index--) {
    const id = reorderedIds[index]!
    if (!movedSet.has(id) && nestedWorktreeIds?.has(id) !== true) {
      beforeId = id
      break
    }
  }
  let afterId: string | undefined
  for (let index = lastMovedIndex + 1; index < reorderedIds.length; index++) {
    const id = reorderedIds[index]!
    if (!movedSet.has(id) && nestedWorktreeIds?.has(id) !== true) {
      afterId = id
      break
    }
  }
  return { beforeId, afterId, orderedMovedIds }
}

function boundOpenEnd(
  reorderedIds: readonly string[],
  movedSet: ReadonlySet<string>,
  rankByWorktreeId?: ReadonlyMap<string, number>
): readonly string[] {
  if (!rankByWorktreeId || reorderedIds.length === 0) {
    return reorderedIds
  }
  const firstMovedIndex = reorderedIds.findIndex((id) => movedSet.has(id))
  if (firstMovedIndex < 0) {
    return reorderedIds
  }
  const lastMovedIndex = reorderedIds.findLastIndex((id) => movedSet.has(id))
  const beforeId = firstMovedIndex > 0 ? reorderedIds[firstMovedIndex - 1] : undefined
  const afterId =
    lastMovedIndex < reorderedIds.length - 1 ? reorderedIds[lastMovedIndex + 1] : undefined
  if ((beforeId === undefined) === (afterId === undefined)) {
    return reorderedIds
  }
  const openTop = beforeId === undefined
  const anchorId = openTop ? afterId : beforeId
  if (anchorId === undefined) {
    return reorderedIds
  }
  const anchorRank = rankByWorktreeId.get(anchorId)
  if (typeof anchorRank !== 'number' || !Number.isFinite(anchorRank)) {
    return reorderedIds
  }
  const direction = openTop ? 1 : -1
  let boundId: string | undefined
  let bestDistance = Number.POSITIVE_INFINITY
  for (const [id, rank] of rankByWorktreeId) {
    if (movedSet.has(id) || !Number.isFinite(rank)) {
      continue
    }
    const distance = (rank - anchorRank) * direction
    if (distance > 0 && distance < bestDistance) {
      bestDistance = distance
      boundId = id
    }
  }
  if (boundId === undefined) {
    return reorderedIds
  }
  const bounded: string[] = openTop ? [boundId] : []
  appendWorktreeIds(bounded, reorderedIds)
  if (!openTop) {
    bounded.push(boundId)
  }
  return bounded
}

function buildOverlappingFallbackOrder(args: {
  groups: readonly WorktreeManualOrderGroup[]
  priorityGroupKey: string
  beforeId: string | undefined
  afterId: string | undefined
  movedIds: readonly string[]
  movedSet: ReadonlySet<string>
  allWorktreeIds: readonly string[]
}): string[] {
  const { groups, priorityGroupKey, beforeId, afterId, movedIds, movedSet, allWorktreeIds } = args
  const vertices: string[] = []
  const vertexIndex = new Map<string, number>()
  const edges: number[][] = []
  const indegree: number[] = []

  const ensureVertex = (id: string): number => {
    let index = vertexIndex.get(id)
    if (index === undefined) {
      index = vertices.length
      vertexIndex.set(id, index)
      vertices.push(id)
      edges.push([])
      indegree.push(0)
    }
    return index
  }

  const addEdge = (from: number, to: number): void => {
    if (from === to) {
      return
    }
    edges[from].push(to)
    indegree[to] += 1
  }

  let priorityGroup: WorktreeManualOrderGroup | undefined
  for (const group of groups) {
    if (group.key === priorityGroupKey) {
      priorityGroup = group
    }
    const nested = group.nestedWorktreeIds
    let lastUnmovedRoot: number | null = null
    let lastUnmovedNested: number | null = null
    for (const id of group.worktreeIds) {
      if (nested?.has(id) !== true) {
        // Any root (even if moved) ends the previous root's nested run.
        lastUnmovedNested = null
        if (movedSet.has(id)) {
          continue
        }
        const vertex = ensureVertex(id)
        if (lastUnmovedRoot !== null) {
          addEdge(lastUnmovedRoot, vertex)
        }
        lastUnmovedRoot = vertex
        continue
      }
      if (movedSet.has(id)) {
        continue
      }
      const vertex = ensureVertex(id)
      if (lastUnmovedNested !== null) {
        addEdge(lastUnmovedNested, vertex)
      }
      lastUnmovedNested = vertex
    }
  }

  const priorityVertices: number[] = []
  if (priorityGroup) {
    const seenPriority = new Set<number>()
    for (const id of priorityGroup.worktreeIds) {
      const vertex = vertexIndex.get(id)
      if (vertex !== undefined && !seenPriority.has(vertex)) {
        seenPriority.add(vertex)
        priorityVertices.push(vertex)
      }
    }
  }

  const mergedUnmoved: string[] = []
  const emitted = new Uint8Array(vertices.length)
  const queue: number[] = []
  for (let vertex = 0; vertex < vertices.length; vertex++) {
    if (indegree[vertex] === 0) {
      queue.push(vertex)
    }
  }

  let head = 0
  let priorityCursor = 0
  let fallbackCursor = 0
  while (mergedUnmoved.length < vertices.length) {
    if (head === queue.length) {
      let nextVertex = -1
      while (priorityCursor < priorityVertices.length) {
        const candidate = priorityVertices[priorityCursor++]
        if (!emitted[candidate]) {
          nextVertex = candidate
          break
        }
      }
      if (nextVertex < 0) {
        while (fallbackCursor < vertices.length) {
          const candidate = fallbackCursor++
          if (!emitted[candidate]) {
            nextVertex = candidate
            break
          }
        }
      }
      if (nextVertex < 0) {
        break
      }
      queue.push(nextVertex)
    }
    const vertex = queue[head++]
    if (emitted[vertex]) {
      continue
    }
    emitted[vertex] = 1
    mergedUnmoved.push(vertices[vertex])
    for (const neighbor of edges[vertex]) {
      indegree[neighbor] -= 1
      if (indegree[neighbor] === 0 && !emitted[neighbor]) {
        queue.push(neighbor)
      }
    }
  }

  const afterIndex = afterId !== undefined ? mergedUnmoved.indexOf(afterId) : -1
  if (afterIndex >= 0) {
    insertWorktreeIds(mergedUnmoved, afterIndex, movedIds)
  } else {
    const beforeIndex = beforeId !== undefined ? mergedUnmoved.indexOf(beforeId) : -1
    insertWorktreeIds(mergedUnmoved, beforeIndex >= 0 ? beforeIndex + 1 : 0, movedIds)
  }
  return mergeVisibleOrderIntoKnownOrder(allWorktreeIds, mergedUnmoved)
}

export function buildOverlappingManualOrderUpdates(args: {
  groups: readonly WorktreeManualOrderGroup[]
  priorityGroup: WorktreeManualOrderGroup
  reorderedPriorityIds: readonly string[]
  movedSet: ReadonlySet<string>
  rankByWorktreeId?: ReadonlyMap<string, number>
  allWorktreeIds: readonly string[]
  now: number
}): Map<string, WorktreeManualOrderUpdate> {
  const { beforeId, afterId, orderedMovedIds } = getStrataSpliceAnchors({
    reorderedIds: args.reorderedPriorityIds,
    movedSet: args.movedSet,
    nestedWorktreeIds: args.priorityGroup.nestedWorktreeIds
  })
  if (orderedMovedIds.length === 0) {
    return new Map()
  }
  const strataIds: string[] = []
  if (beforeId !== undefined) {
    strataIds.push(beforeId)
  }
  appendWorktreeIds(strataIds, orderedMovedIds)
  if (afterId !== undefined) {
    strataIds.push(afterId)
  }
  return buildSparseManualOrderUpdates({
    orderedIds: boundOpenEnd(strataIds, args.movedSet, args.rankByWorktreeId),
    movedIds: orderedMovedIds,
    rankByWorktreeId: args.rankByWorktreeId,
    allWorktreeIds: args.allWorktreeIds,
    now: args.now,
    fallbackOrder: () =>
      buildOverlappingFallbackOrder({
        groups: args.groups,
        priorityGroupKey: args.priorityGroup.key,
        beforeId,
        afterId,
        movedIds: orderedMovedIds,
        movedSet: args.movedSet,
        allWorktreeIds: args.allWorktreeIds
      })
  })
}
