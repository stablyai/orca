import { WorktreeLinkHistory } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { notShared, defineMethod } from '../../core'

export const WORKTREE_LINK_HISTORY_METHOD = defineMethod({
  name: 'worktree.linkHistory',
  ...notShared('workspace'),
  params: WorktreeLinkHistory,
  handler: async (params, { runtime }) => ({
    worktree: await runtime.linkManagedWorktreeHistory(params.worktree, params.formerPath)
  })
})
