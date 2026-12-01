import { BotWorktreeChat } from '../../../../shared/rpc-contract/bots-params'
import { WorktreeSetBotChat } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import type { RuntimeWorktreeRecord } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botChatTakingMail } from './bots-chats'
import { defineMethod, InvalidArgumentError } from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'

export async function isOpenBotHomeChat(
  runtime: Pick<
    OrcaRuntimeService,
    'bots' | 'ensureStructuredAgentSessionHost' | 'getOrchestrationDb' | 'lookAround'
  >,
  homeWorkspaceId: string,
  chatId: string
): Promise<boolean> {
  const bot = botOfHomeWorkspace(runtime.bots.list(), homeWorkspaceId)
  return !!bot && (await botChatTakingMail(runtime, bot, chatId)) !== null
}

export const BOT_WORKTREE_CHAT_METHODS = [
  defineMethod({
    name: 'bots.validateWorktreeChat',
    permission: 'workspace',
    params: WorktreeSetBotChat,
    handler: async ({ worktree, botChat }, { runtime, callerScope }) => {
      if (
        callerScope?.kind !== 'runtime-paired' ||
        !worktree.startsWith('identity:') ||
        botChat.chatId === null ||
        (await runtime.readStoreInstallationId()) !== botChat.homeInstallationId
      ) {
        throw new InvalidArgumentError('This pairing does not serve the requested bot home.')
      }
      return { open: await isOpenBotHomeChat(runtime, botChat.homeWorkspaceId, botChat.chatId) }
    }
  }),
  defineMethod({
    name: 'bots.worktreeChat',
    permission: 'workspace',
    params: BotWorktreeChat,
    handler: async (params, { runtime }) => {
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new InvalidArgumentError('bot_not_found')
      }
      if (params.chatId && !(await botChatTakingMail(runtime, bot, params.chatId))) {
        throw new InvalidArgumentError('Name an open chat of this bot from `orca bot chats`.')
      }
      const remote = async (method: string, args: Record<string, unknown>) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both worktree RPCs return the host's RuntimeWorktreeRecord.
        return (await runtime.callOrchestrationWorkerServer(
          params.worktreeEnvironmentId!,
          method,
          args,
          10_000
        )) as { worktree: RuntimeWorktreeRecord }
      }
      const shown = params.worktreeEnvironmentId
        ? await remote('worktree.show', { worktree: params.worktree })
        : { worktree: await runtime.showManagedWorktree(params.worktree) }
      const homeWorkspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
      const homeInstallationId = await runtime.readStoreInstallationId()
      if (!homeInstallationId) {
        throw new InvalidArgumentError('The bot host installation identity is unavailable.')
      }
      const { worktree } = shown
      const cross = worktree.crossStoreLineage
      const local = worktree.workspaceLineage
      const attached = params.worktreeEnvironmentId
        ? cross?.parent.workspaceKey === homeWorkspaceId &&
          cross.parent.installationId === homeInstallationId &&
          cross.parent.instanceId === bot.folderWorkspaceId &&
          cross.childInstanceId === worktree.instanceId
        : local?.parentWorkspaceKey === homeWorkspaceId &&
          local.parentInstanceId === bot.folderWorkspaceId &&
          local.childInstanceId === worktree.instanceId
      if (!worktree.instanceId || !attached) {
        throw new InvalidArgumentError(
          'The workspace must already be attached directly to this bot home on the selected host.'
        )
      }
      if (params.chatId === undefined) {
        return shown
      }
      if (!worktree.identity) {
        throw new InvalidArgumentError(
          'This host must publish a durable worktree identity before assigning a chat.'
        )
      }
      const updates = {
        worktree: `identity:${worktree.identity.key}`,
        botChat: { homeWorkspaceId, homeInstallationId, chatId: params.chatId }
      }
      // Check again after host reads: a chat closed meanwhile must not accept a new assignment.
      if (params.chatId && !(await botChatTakingMail(runtime, bot, params.chatId))) {
        throw new InvalidArgumentError('The bot chat was closed before the assignment was saved.')
      }
      return params.worktreeEnvironmentId
        ? await remote('worktree.setBotChat', updates)
        : {
            worktree: await runtime.updateManagedWorktreeMeta(updates.worktree, {
              botChat: updates.botChat
            })
          }
    }
  })
]
