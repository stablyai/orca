import type { BotChatTreeIndex } from './bot-chat-tree-index'
import type { BotItemsHost } from './bot-items-runtime'
import type { BotChatAutoClose } from './bot-chat-auto-close'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'

export type { BotChatAutoClose }

/** The bot and chat a session is, for the turn hooks; null for a session that is no bot's. */
export function botChatOfSession(
  runtime: {
    botChatTreeIndex: Pick<BotChatTreeIndex, 'botOfSession'> | null
    botItems: Pick<BotItemsHost, 'chatRootOf'>
  },
  sessionId: string
): { botId: string; chatId: string } | null {
  const botId = runtime.botChatTreeIndex?.botOfSession(sessionId) ?? null
  return botId ? { botId, chatId: runtime.botItems.chatRootOf(sessionId) } : null
}

/** A bot chat's turn started (a message reached it, from any device) or ended: its countdown hears of it. */
export function botChatAutoCloseTurn(
  runtime: Parameters<typeof botChatOfSession>[0] & {
    botChatAutoClose: Pick<BotChatAutoClose, 'turnStarted' | 'turnEnded'> | null
  },
  sessionId: string,
  phase: 'started' | 'ended'
): void {
  const chat = botChatOfSession(runtime, sessionId)
  if (!chat || !runtime.botChatAutoClose) {
    return
  }
  if (phase === 'started') {
    void runtime.botChatAutoClose.turnStarted(chat.botId, chat.chatId)
  } else {
    runtime.botChatAutoClose.turnEnded(chat.botId, chat.chatId)
  }
}

/** Mail reached a bot chat's own address: a close under way is refused, and a chat Orca closed opens
 *  again so the mail is read, as a message from the owner does. */
export function botChatAutoCloseMailArrived(
  runtime: Parameters<typeof botChatOfSession>[0] & {
    botChatAutoClose: Pick<BotChatAutoClose, 'mailArrived'> | null
  },
  handle: string,
  messageType: string | undefined
): void {
  const sessionId = messageType === 'heartbeat' ? null : parseOrcaSessionAddress(handle)
  const chat = sessionId ? botChatOfSession(runtime, sessionId) : null
  if (chat && runtime.botChatAutoClose) {
    void runtime.botChatAutoClose.mailArrived(chat.botId, chat.chatId)
  }
}
