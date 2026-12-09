// Automatically closes a finished bot side chat when it is idle, off-screen, and owes nothing.
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import { botChatAutoClose } from '../../shared/bots/bot-chat-lifecycle'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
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
import {
  sessionTabPlaceCheck,
  type SessionTabPlace
} from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from './bot-background-run-records'
import {
  hasQueuedRecoverableSubmission,
  isProtectedBackgroundRun
} from './bot-finished-chat-eligibility'
import { sideChatOwesNoRunsOrAutomations } from './bot-side-chat-handover'

/** `task`: its items are all done. `report`: the bot sent `worker_done`. `quiet`: 7 quiet days. */
export type FinishedBotChatCloseReason = 'task' | 'report' | 'quiet'

export const QUIET_BOT_CHAT_CLOSE_MS = 7 * 24 * 60 * 60 * 1000

export const botChatLastActivityAt = (
  record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn' | 'reopenedAt'>
): number => Math.max(record.createdAt, record.lastTurn?.at ?? 0, record.reopenedAt ?? 0)

export const hostNow = (host: StructuredAgentSessionHost): number => host.deps.now?.() ?? Date.now()

export const sideChatOwesNothingSync = (
  runtime: OrcaRuntimeService,
  botId: string,
  fromIds: readonly OrcaSessionId[],
  matchIds: ReadonlySet<string>
): boolean => {
  const db = runtime.getExistingOrchestrationDb
    ? runtime.getExistingOrchestrationDb()
    : runtime.getOrchestrationDb()
  return sideChatOwesNoRunsOrAutomations(
    db,
    runtime.listAutomations?.() ?? [],
    botId,
    fromIds,
    matchIds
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

/** Quiet close skips any chat in a tab: retiring a tab drops an unsent phone draft scoped to it. */
const closeablePlace = (place: SessionTabPlace, why: FinishedBotChatCloseReason): boolean =>
  why === 'quiet' ? place === 'background' : place !== 'closed'

export type CloseableBotChat = {
  sessionId: OrcaSessionId
  lastActivityAt: number
  fromIds: OrcaSessionId[]
  matchIds: ReadonlySet<string>
  backgroundRun: boolean
}

/** The open, unviewed side chat running `chatId` in the bot's home on this host, unless it is one
 *  Orca never auto-closes: a Home Chat, group member, protected background run, closed tab or
 *  thread-linked chat. */
export function closeableBotChat(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  chatId: string,
  why: FinishedBotChatCloseReason
): CloseableBotChat | null {
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here') {
    return null
  }
  const { record, sessionId } = resolved
  if (!isOrcaSessionId(sessionId) || host.reads.subscriberCount(sessionId) > 0) {
    return null
  }
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  const backgroundRun = isBotBackgroundRun(runtime.lookAround, record)
  if (
    botHomeOfSession(bot, rootId, createChatOrcaSessionIdResolver(store)) !== null ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    (backgroundRun &&
      (why !== 'quiet' || isProtectedBackgroundRun(runtime.lookAround, bot.id, record, chatIds))) ||
    !closeablePlace(sessionTabPlaceCheck(store)(sessionId), why)
  ) {
    return null
  }
  return isThreadLinkedChat(runtime, chatIds)
    ? null
    : { sessionId, lastActivityAt: botChatLastActivityAt(record), fromIds, matchIds, backgroundRun }
}

/** Closes a finished bot side chat through the normal idle-gated close path when it owes nothing
 *  and nobody is viewing it. Returns true only when the chat was closed. */
export async function closeFinishedBotChat(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  why: FinishedBotChatCloseReason
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly || !isOrcaSessionId(chatId)) {
    return false
  }
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  // The bot's own setting: off keeps its chats open for item and report closes (the quiet sweep is housekeeping).
  if (!bot || (why !== 'quiet' && botChatAutoClose(bot) === 'off')) {
    return false
  }
  const store = readAgentSessionRecordStore()
  if (!store) {
    return false
  }
  const chat = closeableBotChat(runtime, host, bot, store, chatId, why)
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
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  { sessionId, fromIds, matchIds, backgroundRun }: CloseableBotChat,
  why: FinishedBotChatCloseReason
): Promise<boolean> {
  const chatIds = [...matchIds]
  // The bot's setting is read live: a policy change must also stop closes already admitted.
  const policyAllows = (): boolean => {
    const live = runtime.bots.list().find((entry) => entry.id === bot.id) ?? bot
    return why === 'quiet' || botChatAutoClose(live) !== 'off'
  }
  if (!policyAllows()) {
    return false
  }
  const itemsRev = runtime.botItems?.itemWrites?.value
  if (why === 'task') {
    const itemsStore = await runtime.botItems?.existingStore?.().catch(() => null)
    if (!itemsStore) {
      return false
    }
    try {
      const { withItems, withOpenItems } = await itemsStore.chatsHoldingItems(bot.id, chatIds)
      if (withItems.length === 0 || withOpenItems.length > 0) {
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
      policyAllows() &&
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      closeablePlace(sessionTabPlaceCheck(store)(sessionId), why) &&
      (why !== 'quiet' || runtime.chatTabPeople(sessionId).every((person) => person === 'owner')) &&
      host.reads.subscriberCount(sessionId) === 0 &&
      (why !== 'quiet' ||
        hostNow(host) - botChatLastActivityAt(live.record) >= QUIET_BOT_CHAT_CLOSE_MS) &&
      (!backgroundRun ||
        !isProtectedBackgroundRun(runtime.lookAround, bot.id, live.record, chatIds)) &&
      runtime.botItems?.itemWrites?.value === itemsRev &&
      !isThreadLinkedChat(runtime, chatIds) &&
      sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)
    )
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    admitClose: (work) => work.state === 'idle' && recheck()
  })
  return outcome.stopped
}
