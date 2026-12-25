// A bot's chats as a read shows them: its base's chats with live status, tabs, read state and seen
// marks laid over them, read fresh on every read.
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { sanitizeBotChatParents } from '#shared/bots/chats/bot-chat-hierarchy'
import type { BotChatHostFacts } from '#shared/bots/chat-tree/bot-chat-tree-model'
import type { BotChatBaseChat, BotChatInputs } from './bot-chat-tree-base'
import { chatLive, terminalRunChats, type BotChatUnread } from './bot-chat-tree-rows'

/** The base's chats as a read shows them: each with its live status, tab, read state and seen mark,
 *  then the automation runs that have no chat of their own. */
export function overlayBotChats(
  chats: readonly BotChatBaseChat[],
  inputs: BotChatInputs,
  live: {
    rowByPaneKey: ReadonlyMap<string, AgentStatusIpcPayload>
    isUnread: BotChatUnread | undefined
    /** Each chat's tab title, by chat. */
    tabTitles: ReadonlyMap<string, string>
    tabbed: ReadonlySet<string>
    unseen: ReadonlySet<string>
    /** Recorded child -> parentChatId links for this bot. */
    parentByChatId?: ReadonlyMap<string, string>
  }
): BotChatHostFacts[] {
  const shown = chats.filter((chat) => !chat.empty || live.tabbed.has(chat.chatId))
  const validParents = live.parentByChatId
    ? sanitizeBotChatParents(new Set(shown.map((chat) => chat.chatId)), live.parentByChatId)
    : new Map<string, string>()
  return [
    ...shown.map((chat): BotChatHostFacts => {
      const status = live.rowByPaneKey.get(chat.paneKey)
      const parentChatId = validParents.get(chat.chatId)
      return {
        chatId: chat.chatId,
        ...(chat.whoseHome ? { whoseHome: chat.whoseHome } : {}),
        title: chat.whoseHome ? chat.title : live.tabTitles.get(chat.chatId) || chat.title,
        origin: chat.origin,
        ...(chat.originLabel ? { originLabel: chat.originLabel } : {}),
        live: chatLive(status),
        ...(chat.liveSessionId ? { liveSessionId: chat.liveSessionId } : {}),
        lastActiveAt: chat.lastActiveAt,
        unread: live.isUnread?.(chat.paneKey, status) ?? false,
        ...(status?.state === 'done' && status.stateStartedAt
          ? { turnDone: { paneKey: chat.paneKey, at: status.stateStartedAt } }
          : {}),
        closed: chat.closed,
        ...(chat.closed ? { closedAt: chat.lastActiveAt } : {}),
        ...(chat.preview ? { preview: chat.preview } : {}),
        tab: live.tabbed.has(chat.chatId),
        ...(live.unseen.has(chat.chatId) ? { unseen: true } : {}),
        ...(parentChatId ? { parentChatId } : {})
      }
    }),
    ...terminalRunChats(inputs.runs, inputs.automationById, live.rowByPaneKey)
  ]
}
