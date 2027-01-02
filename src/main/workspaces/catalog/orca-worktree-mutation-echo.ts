import { runWorktreeChangeInvalidators } from './worktree-change-invalidators'
import { WORKTREE_BASE_POLL_INTERVAL_MS } from './worktree-base-poll-interval'

// The base marker poller reports a new checkout up to one poll (plus its debounce) after the write.
const ORCA_WORKTREE_MUTATION_SETTLE_MS = WORKTREE_BASE_POLL_INTERVAL_MS + 1_000

// One continuous hold (overlapping or back-to-back writes plus their settle) never outlasts this,
// so a burst of creates cannot keep external changes from the renderer.
const ORCA_WORKTREE_MUTATION_MAX_HOLD_MS = 10_000 + ORCA_WORKTREE_MUTATION_SETTLE_MS

// Large-repo creates and removals (git worktree add/remove, branch delete, and cleanup) outlast
// the short burst cap; bound the hold so external structural changes cannot stay muted indefinitely.
export const WORKTREE_CREATE_MUTATION_MAX_HOLD_MS = 60_000 + ORCA_WORKTREE_MUTATION_SETTLE_MS
export const WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS = 60_000 + ORCA_WORKTREE_MUTATION_SETTLE_MS

type WorktreeMutationHold = {
  originSince: number
  since: number
  settleUntil: number
  maxHoldMs: number
  hardMaxMs: number
}

const activeMutations = new Map<string, number>()
// `settleUntil` is 0 while a write runs; the hold ends for good once nothing is active or settling.
const holds = new Map<string, WorktreeMutationHold>()

function isHoldWithinCap(hold: WorktreeMutationHold, now: number): boolean {
  return now - hold.since < hold.maxHoldMs && now - hold.originSince < hold.hardMaxMs
}

function liveHold(repoId: string, now: number): WorktreeMutationHold | null {
  const hold = holds.get(repoId)
  if (hold && !activeMutations.has(repoId) && now >= hold.settleUntil) {
    holds.delete(repoId)
    return null
  }
  return hold ?? null
}

/**
 * Runs an Orca worktree write, then the single invalidation it owes. The repo's structural watcher
 * notices are held through the write and its echoes, then flushed together.
 */
export async function runOrcaWorktreeMutation<T>(
  repoId: string,
  mutate: () => Promise<T>,
  options?: { maxHoldMs?: number }
): Promise<T> {
  const now = Date.now()
  const requestedMaxHoldMs = options?.maxHoldMs ?? ORCA_WORKTREE_MUTATION_MAX_HOLD_MS
  const existing = liveHold(repoId, now)
  const hold = existing ?? {
    originSince: now,
    since: now,
    settleUntil: 0,
    maxHoldMs: requestedMaxHoldMs,
    hardMaxMs: requestedMaxHoldMs
  }
  hold.settleUntil = 0
  // Keep an already-expired hold released until the repo settles instead of re-arming it with a larger cap.
  if (!existing || isHoldWithinCap(existing, now)) {
    hold.maxHoldMs = Math.max(hold.maxHoldMs, requestedMaxHoldMs)
    hold.hardMaxMs = Math.max(hold.hardMaxMs, requestedMaxHoldMs)
  }
  holds.set(repoId, hold)
  activeMutations.set(repoId, (activeMutations.get(repoId) ?? 0) + 1)
  try {
    return await mutate()
  } finally {
    // A failed write may still have left admin state behind; invalidate either way.
    runWorktreeChangeInvalidators(repoId)
    const remaining = (activeMutations.get(repoId) ?? 1) - 1
    if (remaining > 0) {
      activeMutations.set(repoId, remaining)
    } else {
      activeMutations.delete(repoId)
      const finishedAt = Date.now()
      // Reset extended caps once active work finishes so follow-up default-cap writes keep the short cap,
      // while `originSince + hardMaxMs` bounds back-to-back extended writes.
      if (hold.maxHoldMs > ORCA_WORKTREE_MUTATION_MAX_HOLD_MS) {
        if (isHoldWithinCap(hold, finishedAt)) {
          hold.since = finishedAt
        }
        hold.maxHoldMs = ORCA_WORKTREE_MUTATION_MAX_HOLD_MS
      }
      hold.settleUntil = finishedAt + ORCA_WORKTREE_MUTATION_SETTLE_MS
    }
  }
}

/** Listing now would be overtaken by the write's trailing invalidation or by its own late echoes. */
export function holdsWatchedWorktreeStructure(repoId: string, now = Date.now()): boolean {
  const hold = liveHold(repoId, now)
  // Past the cap, notices flow until the repo fully settles and a later write starts a new hold.
  return hold !== null && isHoldWithinCap(hold, now)
}

/** A create's notice keeps its repo settling a while longer, so the rearm it fires next joins one release. */
export function extendOrcaWorktreeSettle(repoId: string): void {
  const hold = liveHold(repoId, Date.now())
  // Only a settling hold stretches; the cap from `since` still bounds it.
  if (hold && hold.settleUntil > 0) {
    hold.settleUntil = Math.max(hold.settleUntil, Date.now() + ORCA_WORKTREE_MUTATION_SETTLE_MS)
  }
}
