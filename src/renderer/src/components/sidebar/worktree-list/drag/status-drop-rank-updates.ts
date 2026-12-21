import type { WorktreeManualOrderUpdate } from './worktree-manual-order-ranks'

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
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): number | null {
  for (let index = start; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined || writable.has(id)) {
      continue
    }
    const rank = currentRank(rankByWorktreeId, id)
    if (rank !== null) {
      return rank
    }
  }
  return null
}

function writableCountUntilRetained(
  orderedIds: readonly string[],
  start: number,
  writable: ReadonlySet<string>,
  rankByWorktreeId: ReadonlyMap<string, number> | undefined
): number {
  let count = 0
  for (let index = start; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined) {
      continue
    }
    if (!writable.has(id) && currentRank(rankByWorktreeId, id) !== null) {
      break
    }
    if (writable.has(id)) {
      count++
    }
  }
  return count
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
  const writable = new Set(args.draggedIds)
  for (const id of args.targetGroupIds) {
    writable.add(id)
  }
  const orderedIds: string[] = []
  const seen = new Set<string>()
  for (const id of args.orderedIds) {
    if (!seen.has(id)) {
      seen.add(id)
      orderedIds.push(id)
    }
  }
  for (const id of writable) {
    if (!seen.has(id)) {
      seen.add(id)
      orderedIds.push(id)
    }
  }

  const bounded = new Map<string, WorktreeManualOrderUpdate>()
  let previous = Number.POSITIVE_INFINITY
  for (let index = 0; index < orderedIds.length; index++) {
    const id = orderedIds[index]
    if (id === undefined) {
      continue
    }
    if (!writable.has(id)) {
      const retained = currentRank(args.rankByWorktreeId, id)
      if (retained !== null) {
        previous = retained
      }
      continue
    }
    const existing = currentRank(args.rankByWorktreeId, id)
    const floor = nextRetainedRank(orderedIds, index + 1, writable, args.rankByWorktreeId)
    if (existing !== null && existing < previous && (floor === null || existing > floor)) {
      previous = existing
      continue
    }
    const remaining = writableCountUntilRetained(orderedIds, index, writable, args.rankByWorktreeId)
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
  }
  return bounded
}
