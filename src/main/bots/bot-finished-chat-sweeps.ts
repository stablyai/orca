// Bounded passes over open bot-home chats that close finished and quiet side chats at host start
// and once a day.
import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  conversationRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  botChatLastActivityAt,
  closeableBotChat,
  closeFinishedBotChat,
  closeIdleFinishedChat,
  hostNow,
  QUIET_BOT_CHAT_CLOSE_MS,
  sideChatOwesNothingSync,
  type FinishedBotChatCloseReason
} from './bot-finished-chat-close'

export const QUIET_BOT_CHAT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

const START_PASS_LIMIT = 200
const START_PASS_YIELD_EVERY = 250

type HostRecordStore = StructuredAgentSessionHost['deps']['store']

const openSessionIds = (store: HostRecordStore): string[] => [
  ...new Set([...store.listVisibleSessionIds(), ...store.listBackgroundSessionIds()])
]

/** Resolves open session ids to live chats in bot homes, keyed once by home workspace. */
const botHomeChatOf = (store: HostRecordStore, bots: readonly Bot[]) => {
  const botByHome = new Map<string, Bot>(
    bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot])
  )
  return (sessionId: string) => {
    if (!isOrcaSessionId(sessionId)) {
      return null
    }
    const record = store.getConversation(sessionId)
    if (!record || clearedInto(record) !== null) {
      return null
    }
    const bot = botByHome.get(record.location.workspaceId)
    return bot ? { bot, sessionId, record } : null
  }
}

type FinishedBotChat = {
  bot: Bot
  sessionId: OrcaSessionId
  lastActivityAt: number
  why: FinishedBotChatCloseReason
}

/** The tabbed + background chats in bot homes that hold none of the bot's open items and either
 *  hold a closed one (`task`) or have been quiet for 7 days (`quiet`), most recently used first. */
async function finishedBotChatsByLastUse(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bots: readonly Bot[]
): Promise<FinishedBotChat[]> {
  const store = host.deps.store
  const lineageRootOf = createCanonicalOrcaSessionResolver(conversationRecordReader(store))
  const chatOf = botHomeChatOf(store, bots)
  const chatsByBot = new Map<
    Bot,
    { sessionId: OrcaSessionId; ids: OrcaSessionId[]; lastActivityAt: number }[]
  >()
  for (const [index, openId] of openSessionIds(store).entries()) {
    if (index > 0 && index % START_PASS_YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const found = chatOf(openId)
    if (!found) {
      continue
    }
    const { bot, sessionId, record } = found
    const chats = chatsByBot.get(bot) ?? []
    chats.push({
      sessionId,
      ids: [...new Set([lineageRootOf(sessionId), sessionId])],
      lastActivityAt: botChatLastActivityAt(record)
    })
    chatsByBot.set(bot, chats)
  }
  const itemsStore =
    chatsByBot.size > 0 ? await runtime.botItems?.existingStore?.().catch(() => null) : null
  const quietBefore = hostNow(host) - QUIET_BOT_CHAT_CLOSE_MS
  const finished: FinishedBotChat[] = []
  for (const [bot, chats] of chatsByBot) {
    const held = itemsStore
      ? await itemsStore
          .chatsHoldingItems(
            bot.id,
            chats.flatMap((chat) => chat.ids)
          )
          .catch((error: unknown) => {
            host.deps.logger.warn('reading bot chat items at host start failed', {
              scope: 'bot-finished-chat-close',
              botId: bot.id,
              error
            })
            return null
          })
      : { withItems: [], withOpenItems: [] }
    if (!held) {
      continue
    }
    const withItems = new Set(held.withItems)
    const withOpenItems = new Set(held.withOpenItems)
    for (const { sessionId, ids, lastActivityAt } of chats) {
      if (ids.some((id) => withOpenItems.has(id))) {
        continue
      }
      if (ids.some((id) => withItems.has(id))) {
        finished.push({ bot, sessionId, lastActivityAt, why: 'task' })
      } else if (lastActivityAt <= quietBefore) {
        finished.push({ bot, sessionId, lastActivityAt, why: 'quiet' })
      }
    }
  }
  return finished.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

/** One bounded pass at host start over the finished and quiet tabbed + background chats in bot
 *  homes, most recently used first, to clear backlog and any finished task chats previously
 *  skipped while on screen. Only unviewed chats Orca may close that owe nothing count toward the
 *  bound. */
export async function closeFinishedBotChatsOnStart(runtime: OrcaRuntimeService): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const bots = runtime.bots.list()
  if (bots.length === 0) {
    return 0
  }
  const finished = await finishedBotChatsByLastUse(runtime, host, bots)
  const reader = conversationRecordReader(host.deps.store)
  let closed = 0
  let taken = 0
  for (const [index, { bot, sessionId, why }] of finished.entries()) {
    if (taken >= START_PASS_LIMIT) {
      break
    }
    if (index > 0 && index % START_PASS_YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const chat = closeableBotChat(runtime, host, bot, reader, sessionId)
    if (!chat || !sideChatOwesNothingSync(runtime, bot.id, chat.fromIds, chat.matchIds)) {
      continue
    }
    taken += 1
    try {
      if (await closeIdleFinishedChat(runtime, host, bot, reader, chat, why)) {
        closed += 1
      }
    } catch (error: unknown) {
      host.deps.logger.warn('closing finished bot chat at host start failed', {
        scope: 'bot-finished-chat-close',
        sessionId: chat.sessionId,
        error
      })
    }
  }
  return closed
}

export type QuietBotChatSweepCursor = { offset: number }

/** One bounded pass over tabbed + background chats in bot homes older than 7 quiet days.
 *  Rotates via `cursor` so persistently blocked chats cannot starve later eligible ones. */
export async function closeQuietBotChats(
  runtime: OrcaRuntimeService,
  now?: number,
  cursor?: QuietBotChatSweepCursor,
  limit = START_PASS_LIMIT
): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const bots = runtime.bots.list()
  if (bots.length === 0) {
    return 0
  }
  const store = host.deps.store
  const currentTime = now ?? hostNow(host)
  const chatOf = botHomeChatOf(store, bots)
  const openIds = openSessionIds(store)
  const start = openIds.length > 0 && cursor ? cursor.offset % openIds.length : 0
  let visited = 0
  let checked = 0
  let closed = 0
  for (; visited < openIds.length && checked < limit; visited += 1) {
    const found = chatOf(openIds[(start + visited) % openIds.length])
    if (!found || currentTime - botChatLastActivityAt(found.record) < QUIET_BOT_CHAT_CLOSE_MS) {
      continue
    }
    const { bot, sessionId } = found
    checked += 1
    try {
      if (await closeFinishedBotChat(runtime, bot.id, sessionId, 'quiet')) {
        closed += 1
      }
    } catch (error: unknown) {
      host.deps.logger.warn('closing quiet bot chat failed', {
        scope: 'bot-finished-chat-close',
        sessionId,
        error
      })
    }
  }
  if (cursor) {
    cursor.offset = openIds.length > 0 ? (start + visited) % openIds.length : 0
  }
  return closed
}

/** Piggybacks a daily quiet-chat close pass onto the existing idle-sweep tick without new timers. */
export function createDailyQuietBotChatSweep(
  runtime: OrcaRuntimeService,
  intervalMs = QUIET_BOT_CHAT_SWEEP_INTERVAL_MS,
  initialLastRunAt: number | null = null,
  limit = START_PASS_LIMIT
): (now: number) => Promise<number> {
  let lastRunAt = initialLastRunAt
  const cursor: QuietBotChatSweepCursor = { offset: 0 }
  return async (now: number): Promise<number> => {
    if (lastRunAt !== null && now - lastRunAt < intervalMs) {
      return 0
    }
    lastRunAt = now
    return closeQuietBotChats(runtime, now, cursor, limit)
  }
}
