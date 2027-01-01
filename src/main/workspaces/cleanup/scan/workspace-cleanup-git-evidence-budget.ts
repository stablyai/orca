/** Rows one scheduled pass may read from Git (about 5-8 commands each), however many workspaces the profile has. */
export const WORKSPACE_CLEANUP_PASS_READ_BUDGET = 100
// Held back from the queue so a checkout that changed is read this pass wherever the scan reaches it.
const URGENT_SHARE = 0.2

const NEVER_SERVED = 0

export type WorkspaceCleanupEvidenceReadBudget = {
  /** Whether this row may read Git in this pass; a refused row keeps its place and goes first in a later pass.
   *  `urgent` rows (the checkout or its review changed) skip the queue while any read is left. */
  admit: (worktreeId: string, urgent?: boolean) => boolean
  /** The row's evidence was proven unchanged, so it needed no read. */
  markCurrent: (worktreeId: string) => void
  /** When each row seen this pass last had current evidence. */
  servedAt: () => Map<string, number>
}

/** Spends a pass's reads on the rows whose evidence has waited longest, so a large profile is covered
 *  a slice per pass instead of all at once, and no row starves behind the ones scanned first. */
export function createWorkspaceCleanupEvidenceReadBudget(args: {
  priorServedAt: ReadonlyMap<string, number>
  /** Infinity for a user-asked pass, which reads every row. */
  limit: number
  now: number
}): WorkspaceCleanupEvidenceReadBudget {
  const { priorServedAt, limit, now } = args
  const next = new Map<string, number>()
  if (!Number.isFinite(limit)) {
    const serve = (worktreeId: string): boolean => {
      next.set(worktreeId, now)
      return true
    }
    return { admit: serve, markCurrent: serve, servedAt: () => next }
  }
  const queueLimit = Math.max(0, limit - Math.floor(limit * URGENT_SHARE))
  let cutoff = Number.POSITIVE_INFINITY
  if (queueLimit > 0 && priorServedAt.size >= queueLimit) {
    cutoff = [...priorServedAt.values()].sort((a, b) => a - b)[queueLimit - 1]
  }
  // Rows older than the cutoff number fewer than the queue's share; hold theirs from the rows tied at it.
  let reserved = 0
  for (const servedAt of priorServedAt.values()) {
    if (servedAt < cutoff) {
      reserved += 1
    }
  }
  let remaining = limit
  let queueRemaining = queueLimit
  const settled = new Set<string>()
  const releaseReservation = (worktreeId: string, servedAt: number): void => {
    if (servedAt < cutoff && !settled.has(worktreeId)) {
      reserved -= 1
    }
    settled.add(worktreeId)
  }
  return {
    admit: (worktreeId, urgent = false) => {
      // A row never seen before waits with the rows tied at the cutoff.
      const servedAt = priorServedAt.get(worktreeId) ?? cutoff
      const holdsReservation = servedAt < cutoff && !settled.has(worktreeId)
      const queued =
        servedAt <= cutoff &&
        (holdsReservation ? queueRemaining > 0 : queueRemaining - reserved > 0)
      releaseReservation(worktreeId, servedAt)
      if (remaining > 0 && (urgent || queued)) {
        remaining -= 1
        // An urgent row the queue would have served anyway still uses the queue's share first.
        if (queued) {
          queueRemaining -= 1
        }
        next.set(worktreeId, now)
        return true
      }
      next.set(worktreeId, priorServedAt.get(worktreeId) ?? NEVER_SERVED)
      return false
    },
    markCurrent: (worktreeId) => {
      releaseReservation(worktreeId, priorServedAt.get(worktreeId) ?? cutoff)
      next.set(worktreeId, now)
    },
    servedAt: () => next
  }
}
