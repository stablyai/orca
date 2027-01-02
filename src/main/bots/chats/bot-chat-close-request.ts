// `orca bot chats close`: closes one of a bot's side chats on request, the way a finished one closes on
// its own: its agent stops, its history stays and `orca bot chats open` brings it back. One that
// answers a conversation in another app only loses its tab, as the tab's own close does.
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeOfSession } from '#shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type { BotChatCloseOutcome } from '#shared/bots/chats/bot-chat-row'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readStructuredAgentSessionDetachedJobs } from '../../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
import {
  captureStructuredSessionSurface,
  closeStructuredAgentSessionChild,
  retireCapturedStructuredSessionSurface
} from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { keptOpenReleaseRefusal } from '../../runtime/orchestration/db/worker-terminal/worker-terminal-user-keep'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type RunningStructuredSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { workerKeepOpenReason } from '../../runtime/orchestration/terminal-authority/release/worker-terminal-ownership'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { StructuredWorkerIdentity } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { resolveStructuredWorkerForDispatch } from '../../runtime/rpc/methods/orchestration/structured-workers/orchestration-structured-worker-lifecycle'
import { startedForBot } from '../../runtime/rpc/methods/orchestration/worker/start/worker-keep-open-default'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { isThreadLinkedChat, sideChatOwesNothingSync } from './bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from './bot-finished-chat-eligibility'
import { botOfSession } from './bot-session-tabs'
import { sideChatBoundAutomations } from '../runs/bot-side-chat-handover'
import { savedSessionId } from '../../runtime/agent-session/lifecycle/saved-structured-agent-session-restoration'
import { chatPersonOf } from '../team-share/chat-tab-person'

const WORKING = 'It is working, has a message waiting, or waits for an answer.'
const UNKNOWN = 'Orca cannot tell yet whether it is working. Try again.'
const CHANGED = 'It changed while it was being closed. Try again.'
const OWES = 'It has running workers, an unfinished task, unread mail or an unanswered request.'

type WorkerCloseTarget = {
  dispatchId: string
  worker: StructuredWorkerIdentity
  db: OrchestrationDb
}

function workerKeptOpenBecause({ dispatchId, worker, db }: WorkerCloseTarget): {
  reason: string | null
  ownerDispatchId: string
} {
  const resource = db.workerTerminals.getWorkerTerminalResourceByHandle(worker.handle)
  const ownerDispatchId = resource?.owner_dispatch_id ?? dispatchId
  if (
    db.dispatchLookup.getActiveDispatchForTerminal(worker.handle, worker.paneKey) ||
    db.dispatchLookup.hasOpenHelperDispatch(ownerDispatchId) ||
    (ownerDispatchId !== dispatchId && db.dispatchLookup.hasOpenHelperDispatch(dispatchId))
  ) {
    return { reason: WORKING, ownerDispatchId }
  }
  if (!resource) {
    return { reason: 'It has no chat tab here.', ownerDispatchId }
  }
  if (workerKeepOpenReason(resource) === 'user_kept') {
    return { reason: keptOpenReleaseRefusal(ownerDispatchId), ownerDispatchId }
  }
  if (resource.release_state !== 'released') {
    return {
      reason:
        resource.ownership_state === 'owned'
          ? `It has not been released yet. Run: orca orchestration worker-release --dispatch ${ownerDispatchId}`
          : 'It is a worker.',
      ownerDispatchId
    }
  }
  if (resource.ownership_state !== 'owned' && resource.ownership_state !== 'released') {
    return { reason: 'It is a worker.', ownerDispatchId }
  }
  return { reason: null, ownerDispatchId }
}

/** Closes `chatId`, or leaves it open and says why. `askingChatId` is the chat the request came from. */
export async function closeBotChatOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  askingChatId?: string
): Promise<BotChatCloseOutcome> {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  const resolved =
    store && isOrcaSessionId(chatId) ? resolveLineageRunningSession(store, chatId) : null
  if (
    !host ||
    !store ||
    resolved?.kind !== 'here' ||
    !isOrcaSessionId(resolved.sessionId) ||
    !botOfHomeWorkspace([bot], resolved.record.location.workspaceId) ||
    isBotBackgroundRun(runtime.parts.bots.lookAround, resolved.record)
  ) {
    return { chatId, title: null, status: 'refused', reason: `${bot.name} has no such chat here.` }
  }
  return closeResolvedBotChatOnRequest(
    runtime,
    bot,
    chatId,
    resolved,
    resolved.sessionId,
    askingChatId
  )
}

/** Closes an open tab of a finished, released structured worker in `bot`'s folder, keeping its history. */
export async function closeBotWorkerTabOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  dispatchId: string,
  askingChatId?: string
): Promise<BotChatCloseOutcome> {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  const targetId = `dispatch:${dispatchId}`
  if (
    !host ||
    !store ||
    !db ||
    !startedForBot(
      db,
      dispatchId,
      (sessionId) => botOfSession(runtime.parts.bots.records, sessionId)?.id === bot.id
    )
  ) {
    return {
      chatId: targetId,
      title: null,
      status: 'refused',
      reason: `${bot.name} has no such worker here.`
    }
  }
  const worker = resolveStructuredWorkerForDispatch(db, dispatchId)
  const resolved =
    worker && isOrcaSessionId(worker.sessionId)
      ? resolveLineageRunningSession(store, worker.sessionId)
      : null
  if (!worker || resolved?.kind !== 'here' || !isOrcaSessionId(resolved.sessionId)) {
    return {
      chatId: targetId,
      title: null,
      status: 'refused',
      reason: 'It has no chat tab here.'
    }
  }
  const rootId = canonicalOrcaSessionId(resolved.sessionId, store)
  if (!botOfHomeWorkspace([bot], resolved.record.location.workspaceId)) {
    return {
      chatId: rootId,
      title: resolved.record.conversationName ?? null,
      status: 'refused',
      reason: 'It is a worker.'
    }
  }
  return closeResolvedBotChatOnRequest(
    runtime,
    bot,
    rootId,
    resolved,
    resolved.sessionId,
    askingChatId,
    { dispatchId, worker, db }
  )
}

async function closeResolvedBotChatOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  resolved: RunningStructuredSession,
  sessionId: OrcaSessionId,
  askingChatId?: string,
  workerTarget?: WorkerCloseTarget
): Promise<BotChatCloseOutcome> {
  const host = getStructuredAgentSessionHost()!
  const store = readAgentSessionRecordStore()!
  if (host.deps.store.readOnly) {
    throw new Error('Orca cannot close chats on this computer right now.')
  }
  const title = resolved.record.conversationName ?? null
  const refused = (reason: string): BotChatCloseOutcome => ({
    chatId,
    title,
    status: 'refused',
    reason
  })
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]

  /** Why it must stay open, from facts that can be read again right before its agent stops. */
  const keptOpenBecause = (): string | null => {
    const liveBot = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id)
    if (!liveBot) {
      return CHANGED
    }
    if (botHomeOfSession(liveBot, rootId, createChatOrcaSessionIdResolver(store)) !== null) {
      return 'It is a Home Chat.'
    }
    let ownerDispatchId: string | undefined
    if (workerTarget) {
      const check = workerKeptOpenBecause(workerTarget)
      ownerDispatchId = check.ownerDispatchId
      if (check.reason) {
        return check.reason
      }
    } else if (
      resolveStructuredWorkerIdentityForSession(
        sessionId,
        runtime.parts.orchestration.getExistingOrchestrationDb()
      )
    ) {
      return 'It is a worker.'
    }
    if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(rootId)) {
      return 'It belongs to a group chat.'
    }
    const { starter, tab } = chatPersonOf(runtime, runtime.parts.bots.records.list(), sessionId)
    if (starter !== 'owner' || tab !== 'owner') {
      return "It is a teammate's chat."
    }
    if (runtime.parts.chats.chatTabPeople(sessionId).some((person) => person !== 'owner')) {
      return 'A teammate has it open.'
    }
    if (
      sideChatBoundAutomations(runtime.parts.commands.automations.list(), bot.id, matchIds).length >
      0
    ) {
      return 'An automation runs in it.'
    }
    const workerAddresses = workerTarget
      ? [
          workerTarget.worker.handle,
          `dispatch:${ownerDispatchId ?? workerTarget.dispatchId}`,
          `dispatch:${workerTarget.dispatchId}`
        ]
      : undefined
    if (
      !sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds, 'unfinished', workerAddresses)
    ) {
      return OWES
    }
    const status = host.readStatusSummary(sessionId)
    if (
      status?.status === 'attention' ||
      status?.awaitsAnswer ||
      status?.usageLimitContinue ||
      status?.usageLimitSwitch
    ) {
      return WORKING
    }
    return host.reads.subscriberCount(sessionId) > 0 ? 'Someone is looking at it.' : null
  }

  const tabPinned = (): boolean =>
    (
      runtime.parts.host.requireStore().getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).unifiedTabs?.[
        resolved.record.location.workspaceId
      ] ?? []
    ).some((tab) => tab.isPinned && savedSessionId(tab) === sessionId)

  if (
    askingChatId &&
    isOrcaSessionId(askingChatId) &&
    canonicalOrcaSessionId(askingChatId, store) === rootId
  ) {
    return refused('It is the chat you are asking from.')
  }
  const place = sessionTabPlaceCheck(store)
  if (place(sessionId) === 'closed' || (workerTarget && resolved.record.sleptAt !== undefined)) {
    return { chatId, title, status: 'already-closed' }
  }
  const preCheckAt = workerTarget ? (host.deps.now?.() ?? Date.now()) : undefined
  const reason = keptOpenBecause()
  if (reason) {
    return refused(reason)
  }
  const itemsRev = runtime.parts.bots.botItems?.itemWrites?.value
  try {
    const items = await runtime.parts.bots.botItems?.existingStore?.()
    if (items && (await items.openInChats(bot.id, chatIds, 1)).total > 0) {
      return refused('It has open items.')
    }
  } catch {
    return refused('Orca could not read its items. Try again.')
  }
  if (
    (await hasQueuedRecoverableSubmission(host, sessionId)) ||
    // While it switches accounts no turn runs, but Orca continues the cut one.
    (await host.usageLimitContinue.readCleanupUsageLimitWait(sessionId).catch(() => 'waiting')) ===
      'waiting' ||
    (workerTarget &&
      (await readStructuredAgentSessionDetachedJobs(host.deps, sessionId)) !== 'none')
  ) {
    return refused(WORKING)
  }
  const threadLinked = isThreadLinkedChat(runtime, chatIds)
  if (threadLinked || workerTarget) {
    if (place(sessionId) === 'background') {
      return { chatId, title, status: 'already-closed' }
    }
    // Hiding the tab drops the offer to continue work a restart cut.
    const cut = await host.deps.recoveryCapsule?.holds(sessionId).catch(() => null)
    if (cut || cut === null) {
      return refused(cut ? 'It has work to continue after a restart.' : UNKNOWN)
    }
  }
  const late: { reason: string | null; tabClosed?: Promise<unknown> } = { reason: UNKNOWN }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    evictedBy: 'bot-chat-close-requested',
    closesHeldTab: true,
    ...(preCheckAt !== undefined ? { keepPersonInputAfter: preCheckAt } : {}),
    admitClose: (work) => {
      const live = resolveLineageRunningSession(store, sessionId)
      const same = live.kind === 'here' && live.sessionId === sessionId
      late.reason =
        work.state !== 'idle'
          ? work.state === 'busy'
            ? WORKING
            : UNKNOWN
          : !same ||
              runtime.parts.bots.botItems?.itemWrites?.value !== itemsRev ||
              isThreadLinkedChat(runtime, chatIds) !== threadLinked
            ? CHANGED
            : (threadLinked || workerTarget) && tabPinned()
              ? 'Its tab is pinned. Unpin it in Orca first.'
              : keptOpenBecause()
      if (threadLinked && late.reason === null) {
        // Closed fully, it takes no mail, so its next message could not hear back from workers.
        // Queued here, before a message that comes in can start work.
        const surface = captureStructuredSessionSurface(host, sessionId, runtime)
        late.tabClosed = retireCapturedStructuredSessionSurface(
          host,
          sessionId,
          surface,
          runtime,
          true
        )
        return false
      }
      return late.reason === null
    }
  })
  if (late.tabClosed) {
    await late.tabClosed
    return place(sessionId) === 'background'
      ? { chatId, title, status: 'tab-closed' }
      : refused(CHANGED)
  }
  if (outcome.stopped && place(sessionId) === 'closed') {
    return { chatId, title, status: 'closed' }
  }
  // A message that landed after the agent stopped started it again.
  const cameBack = host.hasSession(sessionId) || host.reads.agentStarting(sessionId)
  return refused(
    late.reason ??
      (cameBack ? CHANGED : 'Its agent stopped, but Orca could not close the chat. Try again.')
  )
}
