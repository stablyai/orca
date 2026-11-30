import { WorktreeSetBotChat } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { defineMethod, InvalidArgumentError } from '../../core'

export const WORKTREE_SET_BOT_CHAT_METHOD = defineMethod({
  name: 'worktree.setBotChat',
  permission: 'workspace',
  params: WorktreeSetBotChat,
  handler: async (params, { runtime }) => {
    if (!params.worktree.startsWith('identity:')) {
      throw new InvalidArgumentError('A durable worktree identity is required.')
    }
    return {
      worktree: await runtime.updateManagedWorktreeMeta(params.worktree, {
        botChat: params.botChat
      })
    }
  }
})
