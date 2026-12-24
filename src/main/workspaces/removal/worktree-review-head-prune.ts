import {
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { pruneReviewHeadLocalRefsAfterWorktreeDelete } from '../../git/review-head-ref-prune'
import type { Store } from '../../persistence/loading-store/store'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import {
  getStoredRepoExecutionHostId,
  requireRepoLocalGitRoute
} from '../execution-host/repo-execution-host'

type ReviewHeadPruneStore = Parameters<typeof getLocalProjectWorktreeGitOptions>[0] &
  Pick<Store, 'getRepo'> & {
    getAllWorktreeMeta: () => Record<string, Pick<WorktreeMeta, 'linkedPR' | 'linkedGitLabMR'>>
  }

/**
 * Best-effort: drop durable refs/orca/** pins when the last linked worktree is gone (#10431).
 * Call after the deleted worktree's metadata row is removed, passing the row read before that.
 */
export async function maybePruneReviewHeadRefsAfterWorktreeDelete(
  store: ReviewHeadPruneStore,
  worktreeId: string,
  meta: Pick<WorktreeMeta, 'linkedPR' | 'linkedGitLabMR'> | null | undefined,
  hostId?: ExecutionHostId
): Promise<void> {
  if (!meta?.linkedPR && !meta?.linkedGitLabMR) {
    return
  }
  try {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const repo = store.getRepo(repoId)
    // Remote hosts own their refs; running local git against their path would be wrong.
    if (
      !repo ||
      getStoredRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
      (hostId && getSshTargetIdForExecutionHost(hostId))
    ) {
      return
    }
    requireRepoLocalGitRoute(repo)
    await pruneReviewHeadLocalRefsAfterWorktreeDelete({
      repoPath: repo.path,
      repoId,
      deletedWorktreeId: worktreeId,
      meta,
      finalizeDeletedMetaAndReadSiblings: () => store.getAllWorktreeMeta(),
      localGitOptions: { ...getLocalProjectWorktreeGitOptions(store, repo), cwd: repo.path }
    })
  } catch (error) {
    console.warn(
      `[worktrees] Failed to prune review-head refs after deleting ${worktreeId}:`,
      error
    )
  }
}
