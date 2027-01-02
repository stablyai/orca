import { PINNED_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'

export type WorktreeManualOrderUpdate = {
  manualOrder: number
}

type WorktreeManualOrderGroup = {
  key: string
  worktreeIds: readonly string[]
  parentByWorktreeId?: ReadonlyMap<string, string>
}

const MANUAL_ORDER_STRIDE = 1000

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

function findOpenRankInterval(
  beforeRank: number,
  afterRank: number,
  movedSet: ReadonlySet<string>,
  rankByWorktreeId: ReadonlyMap<string, number>,
  needed: number
): { hi: number; lo: number } | null {
  const inside: number[] = []
  for (const [id, rank] of rankByWorktreeId) {
    if (!movedSet.has(id) && Number.isFinite(rank) && rank > afterRank && rank < beforeRank) {
      inside.push(rank)
    }
  }
  inside.sort((a, b) => b - a)
  let best = { hi: beforeRank, lo: afterRank, gap: 0 }
  for (let i = 0; i <= inside.length; i++) {
    const hi = i === 0 ? beforeRank : inside[i - 1]
    const lo = i < inside.length ? inside[i] : afterRank
    if (hi - lo > best.gap) {
      best = { hi, lo, gap: hi - lo }
    }
  }
  return best.gap > needed ? best : null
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
    const needed = orderedMovedIds.length
    const open = args.fallbackOrder
      ? findOpenRankInterval(beforeRank, afterRank, movedSet, args.rankByWorktreeId, needed)
      : beforeRank - afterRank > needed
        ? { hi: beforeRank, lo: afterRank }
        : null
    // Repeated sparse inserts can exhaust numeric gaps; reindex only when the gap is too dense.
    if (!open) {
      return fallback()
    }
    const step = (open.hi - open.lo) / (needed + 1)
    for (let index = 0; index < needed; index++) {
      nextRanks.push(open.hi - step * (index + 1))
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

type StrataAnchors = { beforeId?: string; afterId?: string; orderedMovedIds: string[] }

function hasMatchingAncestor(
  parents: ReadonlyMap<string, string>,
  id: string,
  match: (parent: string) => boolean,
  limit: number
): boolean {
  for (let p = parents.get(id), hops = 0; p !== undefined && hops < limit; hops++) {
    if (match(p)) {
      return true
    }
    p = parents.get(p)
  }
  return false
}

function getStrataSpliceAnchors(
  reorderedIds: readonly string[],
  movedSet: ReadonlySet<string>,
  parents?: ReadonlyMap<string, string>,
  retainedParentIdentities?: ReadonlySet<string>
): StrataAnchors {
  const first = reorderedIds.findIndex((id) => movedSet.has(id))
  if (first === -1) {
    return { beforeId: undefined, afterId: undefined, orderedMovedIds: [] }
  }
  const last = reorderedIds.findLastIndex((id) => movedSet.has(id))
  const limit = reorderedIds.length
  const orderedMovedIds = reorderedIds.slice(first, last + 1).filter((id) => movedSet.has(id))
  const topMovedIds = parents
    ? orderedMovedIds.filter(
        (id) => !hasMatchingAncestor(parents, id, (p) => movedSet.has(p), limit)
      )
    : orderedMovedIds
  const movedParent = topMovedIds.length > 0 ? parents?.get(topMovedIds[0]) : undefined
  const inSubtree = (id: string | undefined): boolean =>
    id !== undefined && hasMatchingAncestor(parents!, id, (p) => p === movedParent, limit)
  const nested =
    parents !== undefined &&
    movedParent !== undefined &&
    topMovedIds.every((id) => parents.get(id) === movedParent) &&
    (retainedParentIdentities === undefined || retainedParentIdentities.has(movedParent)) &&
    (inSubtree(reorderedIds[first - 1]) || inSubtree(reorderedIds[last + 1]))
  const scan = (start: number, step: number): string | undefined => {
    for (let i = start; i >= 0 && i < limit; i += step) {
      const id = reorderedIds[i]
      if (nested && !inSubtree(id)) {
        return undefined
      }
      if (!movedSet.has(id) && (nested ? parents?.get(id) === movedParent : !parents?.has(id))) {
        return id
      }
    }
    return undefined
  }
  return { beforeId: scan(first - 1, -1), afterId: scan(last + 1, 1), orderedMovedIds: topMovedIds }
}

function findOpenEndBound(
  anchorId: string,
  direction: 1 | -1,
  movedSet: ReadonlySet<string>,
  rankByWorktreeId?: ReadonlyMap<string, number>
): string | undefined {
  const anchorRank = rankByWorktreeId ? getManualOrderRank(rankByWorktreeId, anchorId) : null
  if (!rankByWorktreeId || anchorRank === null) {
    return undefined
  }
  let boundId: string | undefined
  let bestDistance = Number.POSITIVE_INFINITY
  for (const [id, rank] of rankByWorktreeId) {
    const distance = (rank - anchorRank) * direction
    if (!movedSet.has(id) && Number.isFinite(rank) && distance > 0 && distance < bestDistance) {
      bestDistance = distance
      boundId = id
    }
  }
  return boundId
}

function buildOverlappingFallbackOrder(
  groups: readonly WorktreeManualOrderGroup[],
  priorityGroup: WorktreeManualOrderGroup,
  anchors: StrataAnchors,
  movedSet: ReadonlySet<string>,
  allWorktreeIds: readonly string[]
): string[] {
  const isPinned = (key: string): number =>
    key === PINNED_GROUP_KEY || key.endsWith(`|${PINNED_GROUP_KEY}`) ? 1 : 0
  // Natural groups register before PINNED so non-priority ties/cycles preserve natural repo order.
  const orderedGroups = [...groups].sort((a, b) => isPinned(a.key) - isPinned(b.key))
  const vertices: string[] = []
  const vertexIndex = new Map<string, number>()
  const edges: number[][] = []
  const indegree: number[] = []
  const priorityVertices: number[] = []

  for (const group of orderedGroups) {
    const parents = group.parentByWorktreeId
    const isPriority = group === priorityGroup
    const lastByParent = new Map<string, number>()
    for (const id of group.worktreeIds) {
      if (movedSet.has(id)) {
        continue
      }
      let vertex = vertexIndex.get(id)
      if (vertex === undefined) {
        vertex = vertices.push(id) - 1
        vertexIndex.set(id, vertex)
        edges.push([])
        indegree.push(0)
      }
      if (isPriority) {
        priorityVertices.push(vertex)
      }
      const parentKey = parents?.get(id) ?? ''
      const prev: number | undefined = lastByParent.get(parentKey)
      if (prev !== undefined && prev !== vertex) {
        edges[prev].push(vertex)
        indegree[vertex] += 1
      }
      lastByParent.set(parentKey, vertex)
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
  const pickUnemitted = (): number => {
    while (priorityCursor < priorityVertices.length) {
      const v = priorityVertices[priorityCursor++]
      if (!emitted[v]) {
        return v
      }
    }
    while (fallbackCursor < vertices.length) {
      const v = fallbackCursor++
      if (!emitted[v]) {
        return v
      }
    }
    return -1
  }
  while (mergedUnmoved.length < vertices.length) {
    if (head === queue.length) {
      const next = pickUnemitted()
      if (next === -1) {
        break
      }
      queue.push(next)
    }
    const vertex = queue[head++]
    emitted[vertex] = 1
    mergedUnmoved.push(vertices[vertex])
    for (const neighbor of edges[vertex]) {
      if (--indegree[neighbor] === 0 && !emitted[neighbor]) {
        queue.push(neighbor)
      }
    }
  }

  const afterIndex = anchors.afterId !== undefined ? mergedUnmoved.indexOf(anchors.afterId) : -1
  const spliceAt =
    afterIndex !== -1
      ? afterIndex
      : anchors.beforeId !== undefined
        ? mergedUnmoved.indexOf(anchors.beforeId) + 1
        : 0
  const tail = mergedUnmoved.splice(spliceAt)
  for (const id of anchors.orderedMovedIds) {
    mergedUnmoved.push(id)
  }
  for (const id of tail) {
    mergedUnmoved.push(id)
  }
  return mergeVisibleOrderIntoKnownOrder(allWorktreeIds, mergedUnmoved)
}

function hasRepeatedIds(groups: readonly WorktreeManualOrderGroup[]): boolean {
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
  retainedParentIdentities?: ReadonlySet<string>
}): Map<string, WorktreeManualOrderUpdate> {
  const { groups, priorityGroup, movedIds, rankByWorktreeId, allWorktreeIds } = args
  if (groups.length < 2 || !hasRepeatedIds(groups)) {
    return buildSparseManualOrderUpdates(args)
  }
  const anchors = getStrataSpliceAnchors(
    args.reorderedPriorityIds,
    new Set(movedIds),
    priorityGroup.parentByWorktreeId,
    args.retainedParentIdentities
  )
  if (anchors.orderedMovedIds.length === 0) {
    return new Map()
  }
  const rankedMovedSet = new Set(anchors.orderedMovedIds)
  const bound = (id: string | undefined, dir: 1 | -1) =>
    id !== undefined ? findOpenEndBound(id, dir, rankedMovedSet, rankByWorktreeId) : undefined
  const beforeId = anchors.beforeId ?? bound(anchors.afterId, 1)
  const afterId = anchors.afterId ?? bound(anchors.beforeId, -1)
  const strataIds: string[] = beforeId !== undefined ? [beforeId] : []
  for (const id of anchors.orderedMovedIds) {
    strataIds.push(id)
  }
  if (afterId !== undefined) {
    strataIds.push(afterId)
  }
  return buildSparseManualOrderUpdates({
    ...args,
    orderedIds: strataIds,
    movedIds: anchors.orderedMovedIds,
    fallbackOrder: () =>
      buildOverlappingFallbackOrder(groups, priorityGroup, anchors, rankedMovedSet, allWorktreeIds)
  })
}
