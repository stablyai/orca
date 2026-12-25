import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '../../../shared/worktree/types'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { readAllWorktreeMetaForRepo } from '../../persistence/host-qualified-worktree-meta'
import { withWorkspacesRemovedInOrca } from './workspaces-removed-in-orca'

/** Tells the windows which workspaces the listing leaves out because of the user, not a missing drive. */
export function withAbsenceReasons(
  store: Parameters<typeof readAllWorktreeMetaForRepo>[0],
  repo: Repo,
  result: DetectedWorktreeListResult
): DetectedWorktreeListResult {
  const archivedInOrca = Object.entries(readAllWorktreeMetaForRepo(store, repo)).flatMap(
    ([id, meta]) =>
      meta.archivedCheckout && getRepoIdFromWorktreeId(id) === result.repoId ? [id] : []
  )
  return withWorkspacesRemovedInOrca(
    getRepoExecutionHostId(repo),
    archivedInOrca.length > 0 ? { ...result, archivedInOrca } : result
  )
}
