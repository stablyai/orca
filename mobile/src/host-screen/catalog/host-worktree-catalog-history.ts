import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { FencedQueryDecision } from '../../query/fenced-host-query-persistence'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

export function withHostWorktreeCatalogHistory(
  snapshot: WorktreeCatalogSnapshot,
  held: WorktreeCatalogSnapshot | undefined
): WorktreeCatalogSnapshot {
  if (snapshot === held) {
    return snapshot
  }
  const { paged, listing, snapshotId } = snapshot
  if (!paged || !listing || snapshotId === null) {
    return { ...snapshot, revokeHistory: 'legacy' }
  }
  const coverage = listing.coverage
  if (coverage && !coverage.overflow && coverage.unknown.length === 0 && !listing.truncated) {
    const identity = JSON.stringify([paged.scope, snapshotId])
    if (snapshot.worktrees.length > 1_500) {
      return { ...snapshot, revokeHistory: identity }
    }
    return {
      ...snapshot,
      history: {
        identity,
        scope: paged.scope,
        updatedAt: Date.now(),
        worktrees: snapshot.worktrees,
        listing
      }
    }
  }
  const history = held?.history
  if (history?.scope === paged.scope) {
    return { ...snapshot, history }
  }
  if (history || (held?.storedScope && held.storedScope !== paged.scope)) {
    return { ...snapshot, revokeHistory: 'scope-changed' }
  }
  return held?.revokeHistory ? { ...snapshot, revokeHistory: held.revokeHistory } : snapshot
}

export function decideHostWorktreeCatalogRecord(
  snapshot: WorktreeCatalogSnapshot,
  withoutAgentState: (row: Worktree) => Worktree
): FencedQueryDecision<WorktreeCatalogSnapshot> {
  const { history } = snapshot
  if (!history) {
    return snapshot.revokeHistory
      ? { kind: 'delete', identity: snapshot.revokeHistory }
      : { kind: 'none' }
  }
  return {
    kind: 'write',
    identity: history.identity,
    updatedAt: history.updatedAt,
    data: () => ({
      snapshotId: null,
      storedScope: history.scope,
      worktrees: history.worktrees.map(withoutAgentState),
      listing: history.listing
    })
  }
}
