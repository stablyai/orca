// Workspaces restored for a host whose saved project list lacks their project: they have no repo row.
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const unlisted = new WeakSet<Worktree>()

export function markUnlistedSessionWorkspace(worktree: Worktree): void {
  unlisted.add(worktree)
}

/** Lists skip these until a repo row on their host adopts them, so they show no "Unknown" project. */
export function withoutUnlistedSessionWorkspaces<T extends Worktree>(
  rows: readonly T[],
  hasRepoOnHost: (repoId: string, hostId: ExecutionHostId) => boolean
): readonly T[] {
  const hidden = (row: T): boolean =>
    unlisted.has(row) && !(row.hostId && hasRepoOnHost(row.repoId, row.hostId))
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows
}
