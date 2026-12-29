import { readBotConversationActsFor } from '../../../bots/access/bot-conversation-acts-for'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { itemsWriter } from './bots/items/items-caller'
import { readBotWriteTurn } from './bots/access/write-turn'
import { turnActsForOwner } from '../../../bots/access/bot-request-asker'
import { parseExactWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import {
  readBotChatTreeParts,
  runtimeBotChatTreeHost
} from '../../../bots/chat-tree/bot-chat-tree-host'
import {
  isProjectChat,
  linkableProjectRoot,
  removeChatWorkspaceLink,
  saveChatWorkspaceLink
} from '../../../bots/bot-chat-workspace-links'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/chats/bot-chat-row'
import { BotChatLinkWorkspace } from '../../../../shared/rpc-contract/bots-params'
import { namedOrCallerBot } from './bots/access/caller-bot'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

export const LINK_WORKSPACE = defineMethod({
  name: 'bots.chats.linkWorkspace',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotChatLinkWorkspace,
  handler: async (params, context) => {
    const { runtime } = context
    const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
    if (params.callerSessionId && params.callerSessionId !== session) {
      throw new InvalidArgumentError('The calling chat could not be verified.')
    }
    const { bot } = namedOrCallerBot({ botId: params.botId, callerSessionId: session }, context)
    if (session) {
      const caller = itemsWriter(session, context)
      const write = await readBotWriteTurn(runtime, session, context.pairedDeviceId)
      if (
        caller.bot.id !== bot.id ||
        caller.actsForAccounts ||
        !write ||
        !turnActsForOwner(write.turn)
      ) {
        throw new InvalidArgumentError("Only the owner's bot chat can assign project workspaces.")
      }
    }
    const target = parseExactWorktreeIdSelector(params.workspaceId)
    if (!target) {
      throw new InvalidArgumentError('Pass the workspace id from orca worktree list.')
    }
    const raw = params.chatId.startsWith(BOT_CHAT_ID_PREFIX)
      ? params.chatId.slice(BOT_CHAT_ID_PREFIX.length)
      : params.chatId
    const { tree, rootOf } = await readBotChatTreeParts(runtimeBotChatTreeHost(runtime), {
      botId: bot.id,
      chatId: raw
    })
    const chatId = rootOf(raw)
    const database = runtime.getOrchestrationDb()
    let changed: boolean
    if (params.remove) {
      // The exact chat may already be closed or its workspace gone.
      changed = removeChatWorkspaceLink(database, bot.id, target.id, chatId)
    } else {
      const chat = tree.chats.find((row) => row.chatId === chatId)
      if (!chat || !isProjectChat(chat, readBotConversationActsFor(runtime, chatId))) {
        throw new InvalidArgumentError("Choose an open chat belonging to this bot's owner.")
      }
      const roots = await runtime.parts.catalog.listLocalProjectWorktrees(target.repoId)
      const workspace = roots.find((row) => row.id === target.id && linkableProjectRoot(row))
      if (!workspace?.instanceId) {
        throw new InvalidArgumentError('Choose a visible project workspace root on this host.')
      }
      changed = saveChatWorkspaceLink(database, bot.id, {
        workspaceId: workspace.id,
        instanceId: workspace.instanceId,
        chatId
      })
    }
    if (changed) {
      runtime.notifyBotsChanged({ kinds: ['workspaceLinks'], botIds: [bot.id] })
    }
    return { workspaceId: target.id, chatId, changed }
  }
})
