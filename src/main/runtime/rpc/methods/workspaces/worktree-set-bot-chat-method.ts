import { WorktreeSetBotChat } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { defineMethod, InvalidArgumentError } from '../../core'
import { isOpenBotHomeChat } from '../bots-worktree-chat'
import { validatePairedBotChat } from './worktree-paired-bot-chat'

export const WORKTREE_SET_BOT_CHAT_METHOD = defineMethod({
  name: 'worktree.setBotChat',
  permission: 'workspace',
  params: WorktreeSetBotChat,
  handler: async (params, { runtime, callerScope }) => {
    if (!params.worktree.startsWith('identity:')) {
      throw new InvalidArgumentError('A durable worktree identity is required.')
    }
    const { chatId, homeInstallationId, homeWorkspaceId } = params.botChat
    if (chatId !== null) {
      const installationId = await runtime.readStoreInstallationId()
      if (installationId === homeInstallationId) {
        if (!(await isOpenBotHomeChat(runtime, homeWorkspaceId, chatId))) {
          throw new InvalidArgumentError('Name an open chat of this bot from `orca bot chats`.')
        }
      } else {
        if (!installationId || callerScope?.kind !== 'runtime-paired') {
          throw new InvalidArgumentError('Use Move to Chat from the paired bot host.')
        }
        await validatePairedBotChat(runtime, params)
      }
    }
    return {
      worktree: await runtime.updateManagedWorktreeMeta(params.worktree, {
        botChat: params.botChat
      })
    }
  }
})
