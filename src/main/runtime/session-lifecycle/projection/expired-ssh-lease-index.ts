import { sshRemotePtyLeaseAllowsReattach } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type SshRemotePtyLeaseRecord = ReturnType<
  NonNullable<RuntimeStore['getSshRemotePtyLeases']>
>[number]

export const EMPTY_EXPIRED_LEASE_TAB_IDS: ReadonlySet<string | undefined> = new Set()
export const EMPTY_EXPIRED_LEASE_TAB_IDS_BY_WORKTREE: ReadonlyMap<
  string,
  ReadonlySet<string | undefined>
> = new Map()

/** Choose the first eligible orphan: superseded/recycled leases name a successor and must neither offer refused recovery nor shadow a reattachable lease. */
export function isRecentExpiredSshLease(
  lease: SshRemotePtyLeaseRecord,
  now: number,
  graceMs: number
): boolean {
  return (
    lease.state === 'expired' &&
    sshRemotePtyLeaseAllowsReattach(lease) &&
    lease.updatedAt <= now &&
    now - lease.updatedAt <= graceMs
  )
}

/** Index all recent eligible expired leases by worktree in one sweep so multi-worktree scans avoid O(W × L). */
export function indexRecentExpiredSshLeaseTabIdsByWorktree(
  leases: readonly SshRemotePtyLeaseRecord[] | undefined,
  now: number,
  graceMs: number,
  resolveTabId: (lease: SshRemotePtyLeaseRecord) => string | undefined
): ReadonlyMap<string, ReadonlySet<string | undefined>> {
  if (!leases?.length) {
    return EMPTY_EXPIRED_LEASE_TAB_IDS_BY_WORKTREE
  }
  const byWorktree = new Map<string, Set<string | undefined>>()
  for (const lease of leases) {
    if (!lease.worktreeId || !isRecentExpiredSshLease(lease, now, graceMs)) {
      continue
    }
    const tabIds = byWorktree.get(lease.worktreeId) ?? new Set<string | undefined>()
    byWorktree.set(lease.worktreeId, tabIds)
    tabIds.add(resolveTabId(lease))
  }
  return byWorktree
}

/** Collect recent eligible expired lease tab IDs for a single worktree. */
export function collectRecentExpiredSshLeaseTabIdsForWorktree(
  leases: readonly SshRemotePtyLeaseRecord[] | undefined,
  worktreeId: string,
  now: number,
  graceMs: number,
  resolveTabId: (lease: SshRemotePtyLeaseRecord) => string | undefined
): ReadonlySet<string | undefined> {
  if (!leases?.length) {
    return EMPTY_EXPIRED_LEASE_TAB_IDS
  }
  const tabIds = new Set<string | undefined>()
  for (const lease of leases) {
    if (lease.worktreeId === worktreeId && isRecentExpiredSshLease(lease, now, graceMs)) {
      tabIds.add(resolveTabId(lease))
    }
  }
  return tabIds
}
