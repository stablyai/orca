import { WorktreeCreateInitialBranch } from '../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import { withProjectWorktreeCreate } from '../../../../workspaces/creation/worktree-create-in-flight'
import { createInitialBranchForRepo } from '../../../../workspaces/creation/worktree-initial-branch'
import { defineMethod, notShared } from '../../core'
import { worktreeCreateRepoSelector } from './worktree-create-args'

export const WORKTREE_INITIAL_BRANCH_METHOD = defineMethod({
  name: 'worktree.createInitialBranch',
  ...notShared('workspace'),
  params: WorktreeCreateInitialBranch,
  handler: async (params, { runtime }) => {
    const store = runtime.requireStore()
    const repo = await runtime.showRepo(worktreeCreateRepoSelector(params))
    return withProjectWorktreeCreate(repo, async () => {
      const result = await createInitialBranchForRepo(store, repo, params.selectedGitMemberIds)
      if (result.initializedCount > 0) {
        runtime.notifyWorktreesChanged(repo.id)
      }
      return result
    })
  }
})
