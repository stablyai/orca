import { WorktreeLinkHistory } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { linkManagedWorktreeHistory } from '../../../workspaces/metadata/worktree-history-path'
import { notShared, defineMethod } from '../../core'

export const WORKTREE_LINK_HISTORY_METHOD = defineMethod({
  name: 'worktree.linkHistory',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorktreeLinkHistory,
  handler: async (params, { runtime }) => ({
    worktree: await linkManagedWorktreeHistory(runtime.parts, params.worktree, params.formerPath)
  })
})
