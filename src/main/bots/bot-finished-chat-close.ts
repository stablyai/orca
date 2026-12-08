// Automatically closes a finished bot side chat when it is idle, off-screen, and owes nothing.
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session/requests/agent-session-queued-submission'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { findLinkForSession } from '../external-conversations/external-conversation-links'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from './bot-background-run-records'
import { sideChatOwesNoRunsOrAutomations } from './bot-side-chat-handover'

export type FinishedBotChatCloseReason = 'task'

const START_PASS_LIMIT = 200

const rootOf = (id: string) => (isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id)

const sideChatOwesNothingSync = (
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
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here') {
    return false
  }
  const record = resolved.record
  const sessionId = resolved.sessionId
  if (!isOrcaSessionId(sessionId)) {
    return false
  }
  const rootId = canonicalOrcaSessionId(sessionId)
  if (
    botHomeOfSession(bot, rootId, rootOf) !== null ||
    isBotGroupMemberSession(sessionId) ||
    isBotGroupMemberSession(rootId) ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    isBotBackgroundRun(runtime.lookAround, record)
  ) {
    return false
  }
  const tabPlace = sessionTabPlaceCheck(store)
  if (tabPlace(sessionId) === 'closed') {
    return false
  }
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  if (
    isThreadLinkedChat(runtime, chatIds) ||
    host.reads.subscriberCount(sessionId) > 0 ||
    !sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)
  ) {
    return false
  }
  const itemsRev = runtime.botItems?.itemWrites?.value
  if (why === 'task') {
    const itemsStore = await runtime.botItems?.existingStore?.().catch(() => null)
    if (!itemsStore) {
      return false
    }
    try {
      if (!(await itemsStore.hasItemsInChats(bot.id, chatIds))) {
        return false
      }
      const open = await itemsStore.openInChats(bot.id, chatIds, 1)
      if (open.total !== 0) {
        return false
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

/** One bounded pass at host start over tabbed + background chats in bot homes to clear backlog
 *  and any finished task chats previously skipped while on screen. */
export async function closeFinishedBotChatsOnStart(runtime: OrcaRuntimeService): Promise<number> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return 0
  }
  const bots = runtime.bots.list()
  if (bots.length === 0) {
    return 0
  }
  const store = host.deps.store
  const candidates = store
    .listConversations()
    .filter(
      (record) =>
        store.isSessionTabVisible(record.sessionId) || store.isSessionInBackground(record.sessionId)
    )
  let checked = 0
  let closed = 0
  for (const record of candidates) {
    if (checked >= START_PASS_LIMIT) {
      break
    }
    const { sessionId } = record
    if (!isOrcaSessionId(sessionId) || clearedInto(record) !== null) {
      continue
    }
    const bot = botOfHomeWorkspace(bots, record.location.workspaceId)
    if (!bot) {
      continue
    }
    checked += 1
    try {
      if (await closeFinishedBotChat(runtime, bot.id, sessionId, 'task')) {
        closed += 1
      }
    } catch (error: unknown) {
      host.deps.logger.warn('closing finished bot chat at host start failed', {
        scope: 'bot-finished-chat-close',
        sessionId,
        error
      })
    }
  }
  return closed
}
