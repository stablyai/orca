import type { Repo } from '#shared/repository/repo-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { composeWorktreeId } from '#shared/worktree/id'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { getWorktreeRemovalGitOptions } from '../worktree-removal-git-options'
import { resolveWorktreeRemovalHomeForHost } from '../worktree-removal-execution-host-route'
import {
  getNestedWorktreeRemovalPlan,
  assertNestedWorktreeRemovalApproval,
  removeNestedWorktreePlanChildren,
  withReviewedCheckoutIds,
  type NestedWorktreeChildrenRemovalResult
} from '../nested-worktree-removal-plan'
import { assertNoOtherProjectInsideWorktree } from '../other-project-inside-worktree'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { assertLocalWorktreeRemovalServed } from '../local-worktree-removal-admission'
import { assertShownCheckout } from '../shown-checkout'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'

export async function previewNestedWorktreeRemoval(
  context: WorktreeRemovalContext,
  repo: Repo,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<GitWorktreeInfo[]> {
  if (isFolderRepo(repo)) {
    throw new Error('Nested worktree deletion is only available for Git workspaces.')
  }
  assertLocalWorktreeRemovalServed(repo, repo.id, hostId)
  const worktrees = await listWorktreesStrict(
    repo.path,
    getWorktreeRemovalGitOptions(context.store, repo, worktreePath)
  )
  await assertNoOtherProjectInsideWorktree(context.store, repo.id, worktreePath)
  return getNestedWorktreeRemovalPlan({
    repoPath: repo.path,
    worktreePath,
    worktrees,
    home: resolveWorktreeRemovalHomeForHost(hostId)
  })
}

export async function removeApprovedNestedWorktrees(args: {
  context: WorktreeRemovalContext
  repo: Repo
  worktreePath: string
  hostId: ExecutionHostId
  removalArgs: RemoveWorktreeArgs
  remove: (args: RemoveWorktreeArgs) => Promise<RemoveWorktreeResult>
}): Promise<NestedWorktreeChildrenRemovalResult> {
  const { context, repo, worktreePath, hostId, removalArgs, remove } = args
  if (!removalArgs.force || !removalArgs.approvedNestedWorktrees) {
    throw new Error('Deleting nested worktrees requires an explicit confirmation.')
  }
  const plan = await previewNestedWorktreeRemoval(context, repo, worktreePath, hostId)
  assertNestedWorktreeRemovalApproval(plan, removalArgs.approvedNestedWorktrees)
  context.runtime.parts.workspaces.assertNoLiveChildWorker(
    plan.map((entry) => composeWorktreeId(repo.id, entry.path)),
    hostId
  )
  const reviewed = withReviewedCheckoutIds(plan, removalArgs.approvedNestedWorktrees)
  const refreshList = () => notifyWorktreesChanged(context.mainWindow, repo.id)
  for (const entry of reviewed) {
    await assertShownCheckout(
      repo.path,
      entry.path,
      entry.checkoutId,
      getWorktreeRemovalGitOptions(context.store, repo, entry.path),
      refreshList
    )
  }
  return removeNestedWorktreePlanChildren(repo.id, reviewed, (worktreeId, child) =>
    remove({
      ...removalArgs,
      hostId,
      worktreeId,
      approvedNestedWorktrees: undefined,
      shownCheckoutId: child.checkoutId,
      expectedCheckout: child
    })
  )
}
