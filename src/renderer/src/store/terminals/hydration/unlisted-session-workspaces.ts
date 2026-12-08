import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

/**
 * A runtime host's workspace with no project row on that host (one restored while the host's list
 * lacks it). Lists skip it until a row adopts it, so it never shows under an "Unknown" project.
 */
export function withoutUnlistedSessionWorkspaces<T extends Worktree>(
  rows: readonly T[],
  repoRowsById: (repoId: string) => readonly Repo[]
): readonly T[] {
  const hidden = (row: T): boolean =>
    parseExecutionHostId(row.hostId)?.kind === 'runtime' &&
    !repoRowsById(row.repoId).some((repo) => getRepoExecutionHostId(repo) === row.hostId)
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows
}
