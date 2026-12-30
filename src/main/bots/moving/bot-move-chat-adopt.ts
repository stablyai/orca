// A carried chat opened on the new computer as one of the new bot's own, in its old place: a closed
// chat stays closed, and one working in the background has no tab.
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { requireStructuredHost, startBotSession } from '../chats/bot-chat-session'
import { noteBotMoveChatJournal } from './bot-move-chat-journal-runtime'
import type { BotMoveChat } from './bot-move-chats'

export async function adoptBotMoveChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chat: BotMoveChat,
  input: { staging: string; sessionId: string; source: string; home: string; moveId: string }
): Promise<void> {
  await startBotSession(runtime, bot, {
    sessionId: input.sessionId,
    actsFor: { actsFor: [...OWNER_ACTS_FOR] },
    ...(chat.name ? { userConversationName: chat.name } : {}),
    resumeFrom: { providerSessionId: chat.providerSessionId }
  })
  await noteBotMoveChatJournal(runtime, { ...input, oldSessionId: chat.sessionId })
  if (chat.place && !chat.home) {
    const host = await requireStructuredHost(runtime)
    const { committed } = await retireCapturedStructuredSessionSurface(
      host,
      input.sessionId,
      captureStructuredSessionSurface(host, input.sessionId, runtime),
      runtime,
      chat.place === 'background'
    )
    if (!committed) {
      console.warn('[bots] a moved chat kept its tab:', input.sessionId)
    }
  }
}
