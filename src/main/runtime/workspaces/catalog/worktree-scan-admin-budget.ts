import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import { RESOLVED_WORKTREE_REPO_TIMEOUT_MS } from './repo-worktree-row-resolution'

// Sparse patterns and packed-ref/reftable tip edits can evade admin stamps; periodically force a real scan.
export const WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS = 5 * 60_000

// When a repo's native git-common watch is live, watcher events drive refreshes and the forced rescan relaxes to a 30-min backstop.
export const WORKTREE_SCAN_ADMIN_WATCHED_RECONCILE_INTERVAL_MS = 30 * 60_000

/** A live watch's epoch, which moves on every listing or head change; undefined without a live watch. */
type WorktreeAdminWatchEpochReader = (repoId: string) => number | undefined

let worktreeAdminWatchEpochReader: WorktreeAdminWatchEpochReader | null = null

export function setWorktreeAdminWatchEpochReader(
  reader: WorktreeAdminWatchEpochReader | null
): void {
  worktreeAdminWatchEpochReader = reader
}

export function readWorktreeAdminWatchEpoch(repoId: string): number | undefined {
  return worktreeAdminWatchEpochReader?.(repoId)
}

export function isWorktreeAdminWatchLive(repoId: string): boolean {
  return readWorktreeAdminWatchEpoch(repoId) !== undefined
}

/** A quiet watch cannot see `refs/heads` or checkouts deleted elsewhere, so its word expires. */
export function isUnchangedPerAdminWatch(
  repoId: string,
  { watchEpoch, confirmedAt }: Pick<WorktreeCatalogObservation, 'watchEpoch' | 'confirmedAt'>
): boolean {
  return (
    watchEpoch !== undefined &&
    watchEpoch === readWorktreeAdminWatchEpoch(repoId) &&
    Date.now() - confirmedAt < WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS
  )
}

// Reserve fallback git worktree list time inside the caller's budget, even after probe timeout.
const WORKTREE_SCAN_FALLBACK_ALLOWANCE_MS = 1500

// Bound probes inside repo timeout minus fallback allowance; expired probes return null and force a real scan.
// Smaller probe budgets would discard usable results: fallback reads a superset of the same files.
export const WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS =
  RESOLVED_WORKTREE_REPO_TIMEOUT_MS - WORKTREE_SCAN_FALLBACK_ALLOWANCE_MS

/** Repos first scanned together would otherwise all hit the forced rescan on the same poll; only ever shortens it. */
export function staggeredReconcileCeilingMs(repoId: string): number {
  const intervalMs = isWorktreeAdminWatchLive(repoId)
    ? WORKTREE_SCAN_ADMIN_WATCHED_RECONCILE_INTERVAL_MS
    : WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS
  let hash = 0x811c9dc5
  for (let i = 0; i < repoId.length; i += 1) {
    hash = Math.imul(hash ^ repoId.charCodeAt(i), 0x01000193)
  }
  const fraction = (hash >>> 0) / 0x1_0000_0000
  return Math.round(intervalMs * (1 - 0.25 * fraction))
}
