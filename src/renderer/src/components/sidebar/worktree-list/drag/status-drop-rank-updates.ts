import {
  buildFallbackManualOrderUpdates,
  mergeVisibleOrderIntoKnownOrder,
  type WorktreeManualOrderUpdate
} from './worktree-manual-order-ranks'

const MANUAL_ORDER_STRIDE = 1000

function currentRank(
  rankByWorktreeId: ReadonlyMap<string, number> | undefined,
  worktreeId: string
): number | null {
  const rank = rankByWorktreeId?.get(worktreeId)
  return typeof rank === 'number' && Number.isFinite(rank) ? rank : null
}

function nextRetainedRank(
  orderedIds: readonly string[],
  start: number,
  writable: ReadonlySet<string>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined,
  previous: number
): number | null {
  for (let index = start; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined || writable.has(id)) {
      continue
    }
    const rank = currentRank(rankByWorktreeId, id)
    // A retained rank above the ceiling sorts earlier, so it is not a floor.
    if (rank !== null && rank < previous) {
      return rank
    }
  }
  return null
}

function writableCountUntilRetained(
  orderedIds: readonly string[],
  start: number,
  writable: ReadonlySet<string>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined,
  previous: number
): number {
  let count = 0
  for (let index = start; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined) {
      continue
    }
    const rank = currentRank(rankByWorktreeId, id)
    if (!writable.has(id) && rank !== null && rank < previous) {
      break
    }
    if (writable.has(id)) {
      count++
    }
  }
  return count
}

function leadsLaterWritableRanks(
  orderedIds: readonly string[],
  start: number,
  writable: ReadonlySet<string>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined,
  rank: number
): boolean {
  for (let index = start; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined || !writable.has(id)) {
      continue
    }
    const later = currentRank(rankByWorktreeId, id)
    if (later !== null && later >= rank) {
      return false
    }
  }
  return true
}

function ranksDescend(
  ids: readonly string[],
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): boolean {
  const ranks = ids.map((id) => currentRank(rankByWorktreeId, id))
  return ranks.every((rank, index) => rank !== null && (index === 0 || rank < ranks[index - 1]!))
}

/** Keep fallback ranks comparable with rows this drop does not rewrite. */
export function rankUpdatesForStatusDrop(args: {
  orderedIds: readonly string[]
  draggedIds: readonly string[]
  targetGroupIds: readonly string[]
  rankByWorktreeId?: ReadonlyMap<string, number>
  now: number
  updates: ReadonlyMap<string, WorktreeManualOrderUpdate>
}): Map<string, WorktreeManualOrderUpdate> {
  if (args.updates.size === 0) {
    return new Map()
  }
  const dragged = new Set(args.draggedIds)
  const lane = new Set([...args.draggedIds, ...args.targetGroupIds])
  // Settled destination cards keep their ranks; other lanes are left out so they cannot skew the bounds.
  const settled = ranksDescend(
    args.targetGroupIds.filter((id) => !dragged.has(id)),
    args.rankByWorktreeId
  )
  const writable = settled ? dragged : lane
  const orderedIds: string[] = []
  const seen = new Set<string>()
  for (const id of args.orderedIds) {
    if (!seen.has(id) && (!settled || lane.has(id))) {
      seen.add(id)
      orderedIds.push(id)
    }
  }
  for (const id of lane) {
    if (!seen.has(id)) {
      seen.add(id)
      orderedIds.push(id)
    }
  }

  const bounded = new Map<string, WorktreeManualOrderUpdate>()
  let previous = Number.POSITIVE_INFINITY
  let placedWritable = false
  for (let index = 0; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined) {
      continue
    }
    if (!writable.has(id)) {
      const retained = currentRank(args.rankByWorktreeId, id)
      if (retained !== null && retained < previous) {
        previous = retained
      }
      continue
    }
    const existing = currentRank(args.rankByWorktreeId, id)
    const floor = nextRetainedRank(orderedIds, index + 1, writable, args.rankByWorktreeId, previous)
    if (existing !== null && existing < previous && (floor === null || existing > floor)) {
      // Why: a dragged card may only hold a sortOrder rank, which a later sort save can overwrite.
      if (dragged.has(id)) {
        bounded.set(id, { manualOrder: existing })
      }
      previous = existing
      placedWritable = true
      continue
    }
    // Visible order can disagree with stored ranks; keep a destination rank that still leads the lane.
    if (
      !dragged.has(id) &&
      !placedWritable &&
      existing !== null &&
      leadsLaterWritableRanks(orderedIds, index + 1, writable, args.rankByWorktreeId, existing)
    ) {
      previous = existing
      placedWritable = true
      continue
    }
    const remaining = writableCountUntilRetained(
      orderedIds,
      index,
      writable,
      args.rankByWorktreeId,
      previous
    )
    let rank: number
    if (floor === null) {
      const ceiling = Number.isFinite(previous) ? previous : args.now + MANUAL_ORDER_STRIDE
      rank = ceiling - MANUAL_ORDER_STRIDE
    } else if (!Number.isFinite(previous)) {
      rank = floor + remaining * MANUAL_ORDER_STRIDE
    } else if (previous > floor) {
      rank = previous - (previous - floor) / (remaining + 1)
    } else {
      rank = previous - MANUAL_ORDER_STRIDE
    }
    bounded.set(id, { manualOrder: rank })
    previous = rank
    placedWritable = true
  }
  const destination = args.orderedIds.filter((id) => lane.has(id))
  if (ranksDescend(destination, rankAfterUpdates(bounded, args.rankByWorktreeId))) {
    return bounded
  }
  // Why: adjacent doubles can leave no rank strictly between the neighbors.
  return buildFallbackManualOrderUpdates(
    mergeVisibleOrderIntoKnownOrder(
      knownIdsByRank(args.orderedIds, args.rankByWorktreeId),
      args.orderedIds,
      args.draggedIds
    ),
    args.now
  )
}

function rankAfterUpdates(
  updates: ReadonlyMap<string, WorktreeManualOrderUpdate>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): Map<string, number> {
  const ranks = new Map(rankByWorktreeId)
  for (const [id, update] of updates) {
    ranks.set(id, update.manualOrder)
  }
  return ranks
}

function knownIdsByRank(
  orderedIds: readonly string[],
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): string[] {
  const ids = [...new Set([...(rankByWorktreeId?.keys() ?? []), ...orderedIds])]
  return ids.sort((left, right) => {
    const leftRank = currentRank(rankByWorktreeId, left)
    const rightRank = currentRank(rankByWorktreeId, right)
    if (leftRank === null || rightRank === null) {
      return leftRank === rightRank ? 0 : leftRank === null ? 1 : -1
    }
    return rightRank - leftRank
  })
}
