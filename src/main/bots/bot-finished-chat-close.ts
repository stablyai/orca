// Automatically closes a finished bot side chat when it is idle, off-screen, and owes nothing.
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session/requests/agent-session-queued-submission'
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
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from './bot-background-run-records'
import { sideChatOwesNoRunsOrAutomations } from './bot-side-chat-handover'

export type FinishedBotChatCloseReason = 'task' | 'quiet'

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

function isThreadLinkedChat(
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
}

/** The open, unviewed side chat running `chatId` in the bot's home on this host, unless it is one
 *  Orca never auto-closes: a Home Chat, group member, background run, closed tab or thread-linked
 *  chat. */
export function closeableBotChat(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bot: Bot,
  store: AgentSessionRecordReader,
  chatId: string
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
  if (
    botHomeOfSession(bot, rootId, createChatOrcaSessionIdResolver(store)) !== null ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    isBotBackgroundRun(runtime.lookAround, record) ||
    sessionTabPlaceCheck(store)(sessionId) === 'closed'
  ) {
    return null
  }
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  return isThreadLinkedChat(runtime, [...matchIds])
    ? null
    : { sessionId, lastActivityAt: botChatLastActivityAt(record), fromIds, matchIds }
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
  if (!bot) {
    return false
  }
  const store = readAgentSessionRecordStore()
  if (!store) {
    return false
  }
  const chat = closeableBotChat(runtime, host, bot, store, chatId)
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
  { sessionId, fromIds, matchIds }: CloseableBotChat,
  why: FinishedBotChatCloseReason
): Promise<boolean> {
  const chatIds = [...matchIds]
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
  if (!host.hasSession(sessionId)) {
    try {
      const reads = await host.journalReads(sessionId)
      const { submissions } = await reads.input({ kind: 'recoverable-submissions' })
      if (submissions.some(isQueuedAgentJournalSubmission)) {
        return false
      }
    } catch {
      return false
    }
  }
  const recheck = (): boolean => {
    const live = resolveLineageRunningSession(store, sessionId)
    return (
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      sessionTabPlaceCheck(store)(sessionId) !== 'closed' &&
      host.reads.subscriberCount(sessionId) === 0 &&
      (why !== 'quiet' ||
        hostNow(host) - botChatLastActivityAt(live.record) >= QUIET_BOT_CHAT_CLOSE_MS) &&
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
