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
  isThreadLinkedChat,
  newestItemCloseAt,
  QUIET_BOT_CHAT_CLOSE_MS,
  sideChatOwesNothingSync,
  taskChatInUse,
  type FinishedBotChatCloseReason
} from './bot-finished-chat-close'
import { isHeldInChatTab } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { createDeletedBotOrphanSweeper } from './bot-finished-chat-eligibility'
import { createBotChatPinLookup } from './bot-chat-pin-protection'

export const QUIET_BOT_CHAT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

const START_PASS_LIMIT = 200
const START_PASS_YIELD_EVERY = 250

type HostRecordStore = StructuredAgentSessionHost['deps']['store']

const openSessionIds = (store: HostRecordStore): string[] => [
  ...new Set([...store.listVisibleSessionIds(), ...store.listBackgroundSessionIds()])
]

/** Resolves open session ids to live chats in bot homes (or null bot for orphan checks). */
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
    return { bot: botByHome.get(record.location.workspaceId) ?? null, sessionId, record }
  }
}

const createOrphanSweeper = (
  runtime: OrcaRuntimeService,
  bots: readonly Bot[],
  botsRoot?: string | null
) =>
  createDeletedBotOrphanSweeper(
    runtime,
    bots,
    QUIET_BOT_CHAT_CLOSE_MS,
    {
      lastActivityAt: botChatLastActivityAt,
      isThreadLinked: (ids) => isThreadLinkedChat(runtime, ids),
      owesNothing: (fromIds, matchIds) => sideChatOwesNothingSync(runtime, '', fromIds, matchIds)
    },
    botsRoot
  )

type FinishedBotChat = {
  bot: Bot | null
  sessionId: OrcaSessionId
  lastActivityAt: number
  why: FinishedBotChatCloseReason
  /** When a task chat's newest item closed. */
  closedAt?: number
}

/** Finds finished and quiet bot chats for the startup eligibility check, plus quiet tabless
 *  orphans from deleted local bots, most recently used first. */
async function finishedBotChatsByLastUse(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bots: readonly Bot[],
  orphans: ReturnType<typeof createOrphanSweeper>,
  teammateTabs: ReadonlySet<string> | undefined
): Promise<FinishedBotChat[]> {
  const store = host.deps.store
  const lineageRootOf = createCanonicalOrcaSessionResolver(conversationRecordReader(store))
  const chatOf = botHomeChatOf(store, bots)
  const pinned = createBotChatPinLookup(runtime)
  const quietBefore = hostNow(host) - QUIET_BOT_CHAT_CLOSE_MS
  const chatsByBot = new Map<
    Bot,
    { sessionId: OrcaSessionId; ids: OrcaSessionId[]; lastActivityAt: number }[]
  >()
  const finished: FinishedBotChat[] = []
  for (const [index, openId] of openSessionIds(store).entries()) {
    if (index > 0 && index % START_PASS_YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const found = chatOf(openId)
    if (!found) {
      continue
    }
    const { bot, sessionId, record } = found
    const lastActivityAt = botChatLastActivityAt(record)
    if (!bot) {
      if (
        lastActivityAt <= quietBefore &&
        !isHeldInChatTab(store, sessionId, runtime, teammateTabs) &&
        orphans.isCandidate(record)
      ) {
        finished.push({ bot: null, sessionId, lastActivityAt, why: 'quiet' })
      }
      continue
    }
    const ids = [...new Set([lineageRootOf(sessionId), sessionId])]
    // A pinned chat never closes, so it never takes a slot of the bound.
    if (pinned(bot.id, ids)) {
      continue
    }
    const chats = chatsByBot.get(bot) ?? []
    chats.push({ sessionId, ids, lastActivityAt })
    chatsByBot.set(bot, chats)
  }
  const itemsStore =
    chatsByBot.size > 0 ? await runtime.botItems?.existingStore?.().catch(() => null) : null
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
      : { withOpenItems: [], lastClosedAt: {} }
    if (!held) {
      continue
    }
    const withOpenItems = new Set(held.withOpenItems)
    for (const { sessionId, ids, lastActivityAt } of chats) {
      if (ids.some((id) => withOpenItems.has(id))) {
        continue
      }
      const closedAt = newestItemCloseAt(ids, held.lastClosedAt)
      if (closedAt !== null) {
        finished.push({ bot, sessionId, lastActivityAt, why: 'task', closedAt })
      } else if (lastActivityAt <= quietBefore) {
        finished.push({ bot, sessionId, lastActivityAt, why: 'quiet' })
      }
    }
  }
  return finished.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

/** One bounded pass at host start to clear the most recently used finished and quiet chats.
 *  Only tabless chats Orca may close that owe nothing count toward the bound. */
export async function closeFinishedBotChatsOnStart(
  runtime: OrcaRuntimeService,
  botsRoot?: string | null
): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const bots = runtime.bots.list()
  const orphans = createOrphanSweeper(runtime, bots, botsRoot)
  const teammateTabs = runtime.teammateChatTabSessionIds?.()
  const finished = await finishedBotChatsByLastUse(runtime, host, bots, orphans, teammateTabs)
  const reader = conversationRecordReader(host.deps.store)
  let closed = 0
  let taken = 0
  for (const [index, { bot, sessionId, why, closedAt }] of finished.entries()) {
    if (taken >= START_PASS_LIMIT) {
      break
    }
    if (index > 0 && index % START_PASS_YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const chat = bot
      ? closeableBotChat(runtime, host, bot, reader, sessionId, why, teammateTabs)
      : null
    if (
      bot
        ? !chat ||
          !sideChatOwesNothingSync(runtime, bot.id, chat.fromIds, chat.matchIds) ||
          // A task chat still in use stays open, so it takes no slot.
          (closedAt !== undefined && (await taskChatInUse(host, reader, chat.sessionId, closedAt)))
        : isHeldInChatTab(host.deps.store, sessionId, runtime, teammateTabs) ||
          host.reads.subscriberCount(sessionId) > 0
    ) {
      continue
    }
    taken += 1
    try {
      const didClose =
        bot && chat
          ? await closeIdleFinishedChat(runtime, host, bot, reader, chat, why)
          : await orphans.close(sessionId)
      if (didClose) {
        closed += 1
      }
    } catch (error: unknown) {
      host.deps.logger.warn('closing finished bot chat at host start failed', {
        scope: 'bot-finished-chat-close',
        sessionId: chat?.sessionId ?? sessionId,
        error
      })
    }
  }
  return closed
}

export type QuietBotChatSweepCursor = { offset: number }

/** One bounded pass over tabless bot chats older than 7 quiet days.
 *  Rotates via `cursor` so persistently blocked chats cannot starve later eligible ones. */
export async function closeQuietBotChats(
  runtime: OrcaRuntimeService,
  now?: number,
  cursor?: QuietBotChatSweepCursor,
  limit = START_PASS_LIMIT,
  botsRoot?: string | null
): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const bots = runtime.bots.list()
  const store = host.deps.store
  const currentTime = now ?? hostNow(host)
  const chatOf = botHomeChatOf(store, bots)
  const lineageRootOf = createCanonicalOrcaSessionResolver(conversationRecordReader(store))
  const pinned = createBotChatPinLookup(runtime)
  const orphans = createOrphanSweeper(runtime, bots, botsRoot)
  const teammateTabs = runtime.teammateChatTabSessionIds?.()
  const openIds = openSessionIds(store)
  const start = openIds.length > 0 && cursor ? cursor.offset % openIds.length : 0
  let visited = 0
  let checked = 0
  let closed = 0
  for (; visited < openIds.length && checked < limit; visited += 1) {
    if (visited > 0 && visited % START_PASS_YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const found = chatOf(openIds[(start + visited) % openIds.length])
    if (
      !found ||
      currentTime - botChatLastActivityAt(found.record) < QUIET_BOT_CHAT_CLOSE_MS ||
      isHeldInChatTab(store, found.sessionId, runtime, teammateTabs) ||
      (!found.bot && !orphans.isCandidate(found.record)) ||
      (found.bot && pinned(found.bot.id, [lineageRootOf(found.sessionId), found.sessionId]))
    ) {
      continue
    }
    const { bot, sessionId } = found
    checked += 1
    try {
      const didClose = bot
        ? await closeFinishedBotChat(runtime, bot.id, sessionId, 'quiet', teammateTabs)
        : await orphans.close(sessionId)
      if (didClose) {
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
