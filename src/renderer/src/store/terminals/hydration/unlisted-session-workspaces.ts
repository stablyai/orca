// Workspaces restored for a host whose saved project list lacks their project: they have no repo row.
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

// By identity, not object: sort and patch helpers spread rows into copies.
const unlisted = new Set<string>()

const identity = (hostId: string, worktreeId: string): string => `${hostId}\u0000${worktreeId}`

export function markUnlistedSessionWorkspace(hostId: string, worktreeId: string): void {
  unlisted.add(identity(hostId, worktreeId))
}

export function forgetUnlistedSessionWorkspace(hostId: string, worktreeId: string): void {
  unlisted.delete(identity(hostId, worktreeId))
}

/** Lists skip these until a repo row on their host adopts them, so they show no "Unknown" project. */
export function withoutUnlistedSessionWorkspaces<T extends Worktree>(
  rows: readonly T[],
  hasRepoOnHost: (repoId: string, hostId: ExecutionHostId) => boolean
): readonly T[] {
  if (unlisted.size === 0) {
    return rows
  }
  const hidden = (row: T): boolean =>
    row.hostId !== undefined &&
    unlisted.has(identity(row.hostId, row.id)) &&
    !hasRepoOnHost(row.repoId, row.hostId)
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows
}
