// Closing the Chat a bot's `/new` or agent change replaces. Once it is proven stopped it will never
// read for its Runs again, so they stop naming it and a later worker ask there is told at once.
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { retireChatRuns } from '../runtime/orchestration/db/runs/retired-coordinator-runs'

type Closed = Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>

export async function closeReplacedBotChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  close: (
    sessionId: string,
    options: { runtime: OrcaRuntimeService }
  ) => Promise<Closed> = closeStructuredAgentSessionChild
): Promise<Closed> {
  const closed = await close(sessionId, { runtime })
  if (closed.stopped) {
    retireChatRuns(runtime, sessionId)
  }
  return closed
}

/** `/new` and an agent change alike: nothing reads the replaced Chat's unread mail again. */
export async function dropReplacedChatMail(
  runtime: OrcaRuntimeService,
  botId: string,
  replaced: string | null
): Promise<void> {
  if (replaced) {
    // Loaded here: the request outcomes reach bot groups, which open Chats through this module.
    const { dropUnreadBotRequests } =
      await import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    await dropUnreadBotRequests(runtime, botId, 'new-chat', replaced)
  }
}

export async function retireReplacedBotHomeChat(input: {
  bot: Bot
  hasConversation: (sessionId: string) => Promise<boolean> | boolean
  closeChat: (sessionId: string) => Promise<Closed>
  clearChatSession: (botId: string) => Promise<unknown>
  dropUnreadMail: (bot: Bot, replacedSessionId: string | null) => Promise<void>
}): Promise<null> {
  const priorSessionId = input.bot.chatSessionId
  if (!priorSessionId) {
    return null
  }
  if (await input.hasConversation(priorSessionId)) {
    const closed = await input.closeChat(priorSessionId)
    if (!closed.stopped) {
      throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
    }
  }
  await input.clearChatSession(input.bot.id)
  await input.dropUnreadMail(input.bot, priorSessionId)
  return null
}
