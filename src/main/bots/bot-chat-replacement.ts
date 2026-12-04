// Closing and replacing a bot's Home Chat (`/new` or agent change): active Runs hand over once
// durable; finished Runs unbind cleanly.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOutcome
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { retireChatRuns } from '../runtime/orchestration/db/runs/retired-coordinator-runs'
import { carryQueuedMessages, type QueuedCarryHost } from './bot-chat-queued-carry'
import { nameNewHome, type BotHomeHost } from './bot-home-chat-name'
import { handOverBotChatToHome } from './bot-side-chat-handover'

type Closed = Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>

export async function closeReplacedBotChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  close: (
    id: string,
    opts: { runtime: OrcaRuntimeService; skipBotHandover?: boolean }
  ) => Promise<Closed> = closeStructuredAgentSessionChild
): Promise<Closed> {
  return close(sessionId, { runtime, skipBotHandover: true })
}

export async function handOverReplacedBotChatRuns(
  runtime: OrcaRuntimeService,
  bot: Bot,
  replacedSessionId: string | null,
  nextSessionId: string
): Promise<void> {
  if (!replacedSessionId || replacedSessionId === nextSessionId) {
    return
  }
  const chatTitle =
    readAgentSessionRecordStore()?.getRecord(replacedSessionId)?.conversationName ?? null
  await handOverBotChatToHome(runtime, bot, {
    sessionIds: [replacedSessionId],
    chatId: replacedSessionId,
    chatTitle,
    reason: 'replaced',
    targetSessionId: nextSessionId
  })
  // After a handover no Run is bound here; if handover returned early, retire as before.
  retireChatRuns(runtime, replacedSessionId)
}

/** Retired first so failure restores the old tab and leaves the bot pointing at its old Chat. */
export async function replaceBotChat(
  deps: {
    bots: { setChatSession: (botId: string, sessionId: string) => Promise<Bot> }
    createChat: (bot: Bot, sessionId: string) => Promise<void>
    showTab: (bot: Bot, sessionId: string) => Promise<void>
    closeChat: (sessionId: string) => Promise<Closed>
    handOverRuns?: (bot: Bot, replaced: string | null, next: string) => Promise<void>
    dropUnreadMail: (bot: Bot, replaced: string | null) => Promise<void>
  },
  host: BotHomeHost & QueuedCarryHost,
  bot: Bot
): Promise<string> {
  const oldId = bot.chatSessionId
  const hadOld = Boolean(oldId && host.deps.store.getConversation(oldId))
  if (hadOld && oldId) {
    const closed = await deps.closeChat(oldId)
    if (!closed.stopped) {
      throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
    }
  }
  const sessionId = randomUUID()
  try {
    await deps.createChat(bot, sessionId)
    await deps.bots.setChatSession(bot.id, sessionId)
  } catch (error) {
    if (hadOld && oldId) {
      await deps.showTab(bot, oldId).catch(() => undefined)
    }
    throw error
  }
  await deps.handOverRuns?.(bot, oldId, sessionId)
  await carryQueuedMessages(host, oldId, sessionId)
  await deps.dropUnreadMail(bot, oldId)
  await nameNewHome(host, { ...bot, chatSessionId: sessionId }, oldId)
  return sessionId
}

/** `/new` and an agent change alike: nothing reads the replaced Chat's unread mail again. */
export async function dropReplacedChatMail(
  runtime: OrcaRuntimeService,
  botId: string,
  replaced: string | null
): Promise<void> {
  if (replaced) {
    const { dropUnreadBotRequests } =
      await import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    await dropUnreadBotRequests(runtime, botId, 'new-chat', replaced)
  }
}
