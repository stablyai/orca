// Automatically closes a finished bot side chat when it is idle, tabless, and owes nothing.
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import {
  journalSqlReads,
  personSentAfter
} from '../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  closeStructuredAgentSessionChild,
  isHeldInChatTab,
  type StructuredSessionSurfaceRuntime
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatRecordEmpty } from '../runtime/rpc/methods/bots-chats'
import { isBotBackgroundRun } from './bot-background-run-records'
import {
  hasQueuedRecoverableSubmission,
  isProtectedBackgroundRun
} from './bot-finished-chat-eligibility'
import { sideChatOwesNoRunsOrAutomations } from './bot-side-chat-handover'

export type FinishedBotChatCloseReason = 'task' | 'quiet' | 'user'

export type FinishedBotChatCloseRuntime = StructuredSessionSurfaceRuntime &
  Partial<
    Pick<
      OrcaRuntimeService,
      | 'bots'
      | 'botItems'
      | 'lookAround'
      | 'getExistingOrchestrationDb'
      | 'getOrchestrationDb'
      | 'listAutomations'
      | 'getExternalConversationSeam'
      | 'requireStore'
    >
  >

export const QUIET_BOT_CHAT_CLOSE_MS = 7 * 24 * 60 * 60 * 1000

export const botChatLastActivityAt = (
  record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
): number => Math.max(record.createdAt, record.lastTurn?.at ?? 0, record.reopenedAt ?? 0)

export const hostNow = (host: StructuredAgentSessionHost): number => host.deps.now?.() ?? Date.now()

export const sideChatOwesNothingSync = (
  runtime: FinishedBotChatCloseRuntime,
  botId: string,
  fromIds: readonly OrcaSessionId[],
  matchIds: ReadonlySet<string>
): boolean => {
  const db = runtime.getExistingOrchestrationDb
    ? runtime.getExistingOrchestrationDb()
    : runtime.getOrchestrationDb?.()
  return (
    db !== undefined &&
    sideChatOwesNoRunsOrAutomations(db, runtime.listAutomations?.() ?? [], botId, fromIds, matchIds)
  )
}

export function isThreadLinkedChat(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExternalConversationSeam' | 'requireStore'>>,
  ids: readonly string[]
): boolean {
  const seam = runtime.getExternalConversationSeam?.()
  if (seam && ids.some((id) => Boolean(seam.linkForSession(id)))) {
    return true
  }
  try {
    const store = runtime.requireStore?.()
    if (store && ids.some((id) => Boolean(findLinkForSession(store, id)))) {
      return true
    }
  } catch {
    // Store not ready; fall back to seam check above.
  }
  return false
}

export type CloseableBotChat = {
  sessionId: OrcaSessionId
  lastActivityAt: number
  fromIds: OrcaSessionId[]
  matchIds: ReadonlySet<string>
  backgroundRun: boolean
}

/** The tabless side chat running `chatId` in the bot's home on this host, unless it is a
 *  Home Chat, group member, protected background run or
 *  thread-linked chat. */
export function closeableBotChat(
  runtime: FinishedBotChatCloseRuntime,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  chatId: string,
  why: FinishedBotChatCloseReason,
  teammateTabs?: ReadonlySet<string>
): CloseableBotChat | null {
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here') {
    return null
  }
  const { record, sessionId } = resolved
  if (
    !isOrcaSessionId(sessionId) ||
    (why !== 'user' && host.reads.subscriberCount(sessionId) > 0)
  ) {
    return null
  }
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  const backgroundRun = runtime.lookAround ? isBotBackgroundRun(runtime.lookAround, record) : false
  if (
    botHomeOfSession(bot, rootId, createChatOrcaSessionIdResolver(store)) !== null ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    (why === 'user' &&
      (botChatRecordEmpty(record) ||
        Boolean(host.readStatusSummary(sessionId)?.usageLimitContinue))) ||
    (backgroundRun &&
      (why === 'task' ||
        !runtime.lookAround ||
        isProtectedBackgroundRun(runtime.lookAround, bot.id, record, chatIds))) ||
    isHeldInChatTab(host.deps.store, sessionId, runtime, teammateTabs)
  ) {
    return null
  }
  return isThreadLinkedChat(runtime, chatIds)
    ? null
    : { sessionId, lastActivityAt: botChatLastActivityAt(record), fromIds, matchIds, backgroundRun }
}

/** When the newest of `ids`' closed items closed; null when none has a close time. */
export function newestItemCloseAt(
  ids: readonly string[],
  lastClosedAt: Readonly<Record<string, number>>
): number | null {
  const closedAt = ids.flatMap((id) => lastClosedAt[id] ?? [])
  return closedAt.length === 0 ? null : Math.max(...closedAt)
}

/** Any reopen counts, also one Orca makes to deliver a prompt to a closed chat: the chat then stays
 *  until a later item closes in it (or a person closes its tab when it is finished and owes nothing). */
const reopenedSince = (record: Pick<AgentSessionRecord, 'reopenedAt'>, closedAt: number) =>
  (record.reopenedAt ?? 0) > closedAt

/** Whether a finished task chat whose newest item closed at `closedAt` is in use again: since then
 *  its tab was reopened or the agent took a person's send. */
export async function taskChatInUse(
  host: StructuredAgentSessionHost,
  store: AgentSessionRecordReader,
  sessionId: OrcaSessionId,
  closedAt: number
): Promise<boolean> {
  const live = resolveLineageRunningSession(store, sessionId)
  if (live.kind === 'here' && reopenedSince(live.record, closedAt)) {
    return true
  }
  try {
    // A reader-pool read: host.journalReads would open an unloaded conversation.
    return await personSentAfter(
      journalSqlReads(host.deps.journalDatabase.readers, sessionId),
      closedAt
    )
  } catch {
    // Also a legacy chat not yet converted to SQL ("needs conversion"): its sends are unknown, so
    // it stays open until conversion.
    return true
  }
}

/** Closes a finished bot side chat through the normal idle-gated close path when it owes nothing
 *  (and nobody is viewing it, for background sweeps). Returns true only when the chat was closed. */
export async function closeFinishedBotChat(
  runtime: FinishedBotChatCloseRuntime,
  botId: string,
  chatId: string,
  why: FinishedBotChatCloseReason,
  teammateTabs?: ReadonlySet<string>
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly || !isOrcaSessionId(chatId)) {
    return false
  }
  const bot = runtime.bots?.list().find((entry) => entry.id === botId)
  const store = bot ? readAgentSessionRecordStore() : null
  if (!bot || !store) {
    return false
  }
  const chat = closeableBotChat(runtime, host, bot, store, chatId, why, teammateTabs)
  if (
    !chat ||
    (why === 'quiet' && hostNow(host) - chat.lastActivityAt < QUIET_BOT_CHAT_CLOSE_MS) ||
    !sideChatOwesNothingSync(runtime, bot.id, chat.fromIds, chat.matchIds)
  ) {
    return false
  }
  return closeIdleFinishedChat(runtime, host, bot, store, chat, why)
}

/** The items, queued-input and idle-gated close steps for a chat `closeableBotChat` admitted. */
export async function closeIdleFinishedChat(
  runtime: FinishedBotChatCloseRuntime,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  { sessionId, fromIds, matchIds, backgroundRun }: CloseableBotChat,
  why: FinishedBotChatCloseReason
): Promise<boolean> {
  const chatIds = [...matchIds]
  const itemsRev = runtime.botItems?.itemWrites?.value
  let taskClosedAt: number | null = null
  if (why === 'task') {
    const itemsStore = await runtime.botItems?.existingStore?.().catch(() => null)
    if (!itemsStore) {
      return false
    }
    try {
      const { withOpenItems, lastClosedAt } = await itemsStore.chatsHoldingItems(bot.id, chatIds)
      taskClosedAt = newestItemCloseAt(chatIds, lastClosedAt)
      if (
        withOpenItems.length > 0 ||
        taskClosedAt === null ||
        (await taskChatInUse(host, store, sessionId, taskClosedAt))
      ) {
        return false
      }
    } catch {
      return false
    }
  } else if (runtime.botItems?.existingStore) {
    try {
      const itemsStore = await runtime.botItems.existingStore()
      if (itemsStore) {
        const open = await itemsStore.openInChats(bot.id, chatIds, 1)
        if (open.total !== 0) {
          return false
        }
      }
    } catch {
      return false
    }
  }
  if (await hasQueuedRecoverableSubmission(host, sessionId)) {
    return false
  }
  const recheck = (): boolean => {
    const live = resolveLineageRunningSession(store, sessionId)
    return (
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      // A reopen during the reads above keeps a task chat.
      (taskClosedAt === null || !reopenedSince(live.record, taskClosedAt)) &&
      (why === 'user' || host.reads.subscriberCount(sessionId) === 0) &&
      (why !== 'user' ||
        (!botChatRecordEmpty(live.record) &&
          !host.readStatusSummary(sessionId)?.usageLimitContinue)) &&
      (why !== 'quiet' ||
        hostNow(host) - botChatLastActivityAt(live.record) >= QUIET_BOT_CHAT_CLOSE_MS) &&
      (!backgroundRun ||
        (Boolean(runtime.lookAround) &&
          !isProtectedBackgroundRun(runtime.lookAround, bot.id, live.record, chatIds))) &&
      runtime.botItems?.itemWrites?.value === itemsRev &&
      !isThreadLinkedChat(runtime, chatIds) &&
      sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)
    )
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => work.state === 'idle' && recheck(),
    keepPersonInputAfter: taskClosedAt ?? undefined
  })
  return outcome.stopped
}
