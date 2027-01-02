export type WorktreeManualOrderUpdate = {
  manualOrder: number
}

type WorktreeManualOrderGroup = {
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

function buildSparseManualOrderUpdates(args: {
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

type StrataAnchors = {
  beforeId: string | undefined
  afterId: string | undefined
  orderedMovedIds: string[]
}

function getStrataSpliceAnchors(
  reorderedIds: readonly string[],
  movedSet: ReadonlySet<string>,
  nested?: ReadonlySet<string>
): StrataAnchors {
  let first = -1
  let last = -1
  const orderedMovedIds: string[] = []
  for (let i = 0; i < reorderedIds.length; i++) {
    const id = reorderedIds[i]
    if (movedSet.has(id)) {
      if (first === -1) {
        first = i
      }
      last = i
      orderedMovedIds.push(id)
    }
  }
  if (orderedMovedIds.length === 0) {
    return { beforeId: undefined, afterId: undefined, orderedMovedIds }
  }
  const left = first > 0 ? reorderedIds[first - 1] : undefined
  const right = last < reorderedIds.length - 1 ? reorderedIds[last + 1] : undefined
  if (nested && nested.has(orderedMovedIds[0])) {
    const leftNested = left !== undefined && nested.has(left)
    const rightNested = right !== undefined && nested.has(right)
    if (leftNested || rightNested) {
      return {
        beforeId: leftNested ? left : undefined,
        afterId: rightNested ? right : undefined,
        orderedMovedIds
      }
    }
  }
  const findRoot = (start: number, step: number): string | undefined => {
    for (let i = start; i >= 0 && i < reorderedIds.length; i += step) {
      if (!movedSet.has(reorderedIds[i]) && !nested?.has(reorderedIds[i])) {
        return reorderedIds[i]
      }
    }
    return undefined
  }
  return { beforeId: findRoot(first - 1, -1), afterId: findRoot(last + 1, 1), orderedMovedIds }
}

function boundOpenEnd(
  reorderedIds: readonly string[],
  anchors: StrataAnchors,
  movedSet: ReadonlySet<string>,
  rankByWorktreeId?: ReadonlyMap<string, number>
): readonly string[] {
  if (!rankByWorktreeId || (anchors.beforeId === undefined) === (anchors.afterId === undefined)) {
    return reorderedIds
  }
  const openTop = anchors.beforeId === undefined
  const anchorRank = getManualOrderRank(
    rankByWorktreeId,
    openTop ? anchors.afterId : anchors.beforeId
  )
  if (anchorRank === null) {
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

function buildOverlappingFallbackOrder(
  groups: readonly WorktreeManualOrderGroup[],
  priorityGroup: WorktreeManualOrderGroup,
  anchors: StrataAnchors,
  movedSet: ReadonlySet<string>,
  allWorktreeIds: readonly string[]
): string[] {
  const vertices: string[] = []
  const vertexIndex = new Map<string, number>()
  const edges: number[][] = []
  const indegree: number[] = []
  const priorityVertices: number[] = []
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

  for (const group of groups) {
    const nested = group.nestedWorktreeIds
    const isPriority = group === priorityGroup
    let lastRoot: number | null = null
    let lastNested: number | null = null
    for (const id of group.worktreeIds) {
      const isNested = nested?.has(id) === true
      if (!isNested) {
        // Any root (even if moved) ends the previous root's nested run.
        lastNested = null
      }
      if (movedSet.has(id)) {
        continue
      }
      const vertex = ensureVertex(id)
      if (isPriority) {
        priorityVertices.push(vertex)
      }
      const prev = isNested ? lastNested : lastRoot
      if (prev !== null && prev !== vertex) {
        edges[prev].push(vertex)
        indegree[vertex] += 1
      }
      if (isNested) {
        lastNested = vertex
      } else {
        lastRoot = vertex
      }
    }
  }

  const mergedUnmoved: string[] = []
  const emitted = new Uint8Array(vertices.length)
  const queue: number[] = []
  for (let v = 0; v < vertices.length; v++) {
    if (indegree[v] === 0) {
      queue.push(v)
    }
  }
  let head = 0
  let priorityCursor = 0
  let fallbackCursor = 0
  const pickCycleBreak = (): number => {
    while (priorityCursor < priorityVertices.length) {
      const candidate = priorityVertices[priorityCursor++]
      if (!emitted[candidate]) {
        return candidate
      }
    }
    while (fallbackCursor < vertices.length) {
      const candidate = fallbackCursor++
      if (!emitted[candidate]) {
        return candidate
      }
    }
    return -1
  }
  while (mergedUnmoved.length < vertices.length) {
    if (head === queue.length) {
      const next = pickCycleBreak()
      if (next === -1) {
        break
      }
      queue.push(next)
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

  const afterIndex = anchors.afterId !== undefined ? mergedUnmoved.indexOf(anchors.afterId) : -1
  const beforeIndex =
    afterIndex === -1 && anchors.beforeId !== undefined
      ? mergedUnmoved.indexOf(anchors.beforeId)
      : -1
  const spliceAt = afterIndex !== -1 ? afterIndex : beforeIndex !== -1 ? beforeIndex + 1 : 0
  insertWorktreeIds(mergedUnmoved, spliceAt, anchors.orderedMovedIds)
  return mergeVisibleOrderIntoKnownOrder(allWorktreeIds, mergedUnmoved)
}

function hasRepeatedIds(groups: readonly WorktreeManualOrderGroup[]): boolean {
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

export function buildGroupManualOrderUpdates(args: {
  groups: readonly WorktreeManualOrderGroup[]
  priorityGroup: WorktreeManualOrderGroup
  reorderedPriorityIds: readonly string[]
  orderedIds: readonly string[]
  movedIds: readonly string[]
  rankByWorktreeId?: ReadonlyMap<string, number>
  allWorktreeIds: readonly string[]
  now: number
}): Map<string, WorktreeManualOrderUpdate> {
  const { groups, priorityGroup, reorderedPriorityIds, movedIds, rankByWorktreeId } = args
  const { allWorktreeIds, now } = args
  if (!hasRepeatedIds(groups)) {
    return buildSparseManualOrderUpdates({
      orderedIds: args.orderedIds,
      movedIds,
      rankByWorktreeId,
      allWorktreeIds,
      now
    })
  }
  const movedSet = new Set(movedIds)
  const anchors = getStrataSpliceAnchors(
    reorderedPriorityIds,
    movedSet,
    priorityGroup.nestedWorktreeIds
  )
  if (anchors.orderedMovedIds.length === 0) {
    return new Map()
  }
  const strataIds: string[] = anchors.beforeId !== undefined ? [anchors.beforeId] : []
  appendWorktreeIds(strataIds, anchors.orderedMovedIds)
  if (anchors.afterId !== undefined) {
    strataIds.push(anchors.afterId)
  }
  return buildSparseManualOrderUpdates({
    orderedIds: boundOpenEnd(strataIds, anchors, movedSet, rankByWorktreeId),
    movedIds: anchors.orderedMovedIds,
    rankByWorktreeId,
    allWorktreeIds,
    now,
    fallbackOrder: () =>
      buildOverlappingFallbackOrder(groups, priorityGroup, anchors, movedSet, allWorktreeIds)
  })
}
