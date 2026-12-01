import { WorktreeSetBotChat } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { defineMethod, InvalidArgumentError } from '../../core'
import { botChatTakingMail } from '../bots-chats'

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
        const bot = runtime.bots
          .list()
          .find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === homeWorkspaceId)
        if (!bot || !(await botChatTakingMail(runtime, bot, chatId))) {
          throw new InvalidArgumentError('Name an open chat of this bot from `orca bot chats`.')
        }
      } else if (!installationId || callerScope?.kind !== 'runtime-paired') {
        // The bot host validates the destination before forwarding over its authenticated runtime pairing.
        throw new InvalidArgumentError(
          'Only a paired bot host can assign a chat in another installation.'
        )
      }
    }
    return {
      worktree: await runtime.updateManagedWorktreeMeta(params.worktree, {
        botChat: params.botChat
      })
    }
  }
})
