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
import { quotePosixDoubleQuotedUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  captureStructuredSessionSurface,
  closeStructuredAgentSessionChild,
  retireCapturedStructuredSessionSurface
} from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { isThreadLinkedChat, sideChatOwesNothingSync } from './bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from './bot-finished-chat-eligibility'
import { sideChatBoundAutomations } from '../runs/bot-side-chat-handover'
import { savedSessionId } from '../../runtime/agent-session/lifecycle/saved-structured-agent-session-restoration'
import { chatPersonOf } from '../team-share/chat-tab-person'

const WORKING = 'It is working, has a message waiting, or waits for an answer.'
const UNKNOWN = 'Orca cannot tell yet whether it is working. Try again.'
const CHANGED = 'It changed while it was being closed. Try again.'

function settleHandoffs(
  runtime: OrcaRuntimeService,
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: OrcaSessionId,
  stillClosed: () => boolean,
  select: () => string[] | null
): string | null {
  try {
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    if (
      !db ||
      !stillClosed() ||
      host.hasSession(sessionId) ||
      host.reads.agentStarting(sessionId) ||
      host.reads.startWindingDown(sessionId)
    ) {
      return CHANGED
    }
    return db.botRequests.dropChatHandoffs(select) ? null : CHANGED
  } catch {
    return 'Orca could not drop its handoffs. Try again.'
  }
}

async function settleAfterClose(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: OrcaSessionId,
  stillClosed: () => boolean,
  settle: () => string | null
): Promise<string | null> {
  const failure = (await hasQueuedRecoverableSubmission(host, sessionId)) ? WORKING : settle()
  if (!failure || !stillClosed()) {
    return failure
  }
  // Only the original close may restore mail. A retry must leave an already closed chat alone.
  try {
    await host.tabs.setSessionTabVisibility(sessionId, false, undefined, {
      background: true,
      check: () => {
        if (!stillClosed()) {
          throw new Error(CHANGED)
        }
      }
    })
    return failure
  } catch {
    return stillClosed() ? 'Orca could not drop the handoffs or restore mail delivery.' : CHANGED
  }
}

function requestedChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  dropHandoffs: boolean
) {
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
    return null
  }
  if (host.deps.store.readOnly) {
    throw new Error('Orca cannot close chats on this computer right now.')
  }
  const { sessionId, record } = resolved
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const place = sessionTabPlaceCheck(store)
  const retry = place(sessionId) === 'closed'
  const snapshot = retry &&
    dropHandoffs && {
      record: host.deps.store.recordStamp(sessionId),
      db: runtime.parts.orchestration.getExistingOrchestrationDb()
    }
  const sameChat = () => {
    const live = resolveLineageRunningSession(store, chatId)
    return (
      getStructuredAgentSessionHost() === host &&
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      (!snapshot ||
        (snapshot.record !== undefined &&
          snapshot.record === host.deps.store.recordStamp(sessionId) &&
          snapshot.db === runtime.parts.orchestration.getExistingOrchestrationDb())) &&
      canonicalOrcaSessionId(sessionId, store) === rootId &&
      live.record.location.workspaceId === record.location.workspaceId &&
      !isBotBackgroundRun(runtime.parts.bots.lookAround, live.record)
    )
  }
  return { host, store, sessionId, rootId, record, place, sameChat, retry }
}

/** Closes `chatId`, or says why it couldn't. `askingChatId` is the chat the request came from. */
export async function closeBotChatOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  askingChatId?: string,
  dropHandoffs = false
): Promise<BotChatCloseOutcome> {
  const chat = requestedChat(runtime, bot, chatId, dropHandoffs)
  if (!chat) {
    return { chatId, title: null, status: 'refused', reason: `${bot.name} has no such chat here.` }
  }
  const { host, store, sessionId, rootId, record, place, sameChat, retry } = chat
  const title = record.conversationName ?? null
  let reopened = false
  const stillClosed = () => !reopened && sameChat() && place(sessionId) === 'closed'
  const refused = (reason: string): BotChatCloseOutcome => ({
    chatId,
    title,
    status: 'refused',
    reason:
      dropHandoffs && stillClosed()
        ? `${reason} The chat is closed. Retry with --drop-handoffs or run \`orca bot chats open ${chatId} --bot=${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` to receive mail.`
        : reason
  })
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  let candidates: Set<string> | undefined
  let eligible: string[] = []

  /** Why it must stay open, from facts that can be read again right before its agent stops. */
  const keptOpenBecause = (): string | null => {
    const liveBot = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id)
    if (!liveBot || !botOfHomeWorkspace([liveBot], record.location.workspaceId)) {
      return CHANGED
    }
    if (botHomeOfSession(liveBot, rootId, createChatOrcaSessionIdResolver(store)) !== null) {
      return 'It is a Home Chat.'
    }
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    if (resolveStructuredWorkerIdentityForSession(sessionId, db)) {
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
    const automations = runtime.parts.commands.automations.list()
    if (sideChatBoundAutomations(automations, bot.id, matchIds).length > 0) {
      return 'An automation runs in it.'
    }
    eligible = []
    const collect = dropHandoffs && !isThreadLinkedChat(runtime, chatIds) ? eligible : undefined
    if (!sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds, collect)) {
      return 'It has running workers, unread mail or an unanswered request.'
    }
    // A new handoff sent during the async checks must keep the chat open.
    if (collect) {
      candidates ??= new Set(collect)
      if (collect.some((id) => !candidates?.has(id))) {
        return CHANGED
      }
    }
    const status = host.readStatusSummary(sessionId)
    if (status?.status === 'attention' || status?.awaitsAnswer || status?.usageLimitContinue) {
      return WORKING
    }
    return host.reads.subscriberCount(sessionId) > 0 ? 'Someone is looking at it.' : null
  }

  const tabPinned = (): boolean =>
    (
      runtime.parts.host.requireStore().getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).unifiedTabs?.[
        record.location.workspaceId
      ] ?? []
    ).some((tab) => tab.isPinned && savedSessionId(tab) === sessionId)

  if (
    askingChatId &&
    isOrcaSessionId(askingChatId) &&
    canonicalOrcaSessionId(askingChatId, store) === rootId
  ) {
    return refused('It is the chat you are asking from.')
  }
  const reason = retry && !dropHandoffs ? null : keptOpenBecause()
  if (reason) {
    return refused(reason)
  }
  if (retry && eligible.length === 0) {
    return { chatId, title, status: 'already-closed' }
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
  if (retry && host.hasSession(sessionId)) {
    return refused(UNKNOWN)
  }
  if (await hasQueuedRecoverableSubmission(host, sessionId)) {
    return refused(WORKING)
  }
  const threadLinked = isThreadLinkedChat(runtime, chatIds)
  if (retry && threadLinked) {
    return refused(CHANGED)
  }
  if (threadLinked || retry) {
    if (threadLinked && place(sessionId) === 'background') {
      return { chatId, title, status: 'already-closed' }
    }
    // Preserve an offer to continue work a restart cut.
    const cut = await host.deps.recoveryCapsule?.holds(sessionId).catch(() => null)
    if (cut || cut === null) {
      return refused(cut ? 'It has work to continue after a restart.' : UNKNOWN)
    }
  }
  const late: { reason: string | null; tabClosed?: Promise<unknown> } = { reason: UNKNOWN }
  // A normal handover would wake Home about the very requests we're giving up.
  const dropping = !retry && eligible.length > 0
  const checkClose = () =>
    !sameChat() ||
    runtime.parts.bots.botItems?.itemWrites?.value !== itemsRev ||
    isThreadLinkedChat(runtime, chatIds) !== threadLinked
      ? CHANGED
      : threadLinked && tabPinned()
        ? 'Its tab is pinned. Unpin it in Orca first.'
        : keptOpenBecause()
  const settle = () =>
    settleHandoffs(runtime, host, sessionId, stillClosed, () => (checkClose() ? null : eligible))
  const beforeBotHandover = async () => {
    if (!stillClosed()) {
      late.reason = CHANGED
      return false
    }
    // Watch committed tab changes because two reopens can share a reopenedAt timestamp.
    const unsubscribe = host.deps.store.onRecordsChanged((_, tabsChanged) => {
      if (tabsChanged && place(sessionId) !== 'closed') {
        reopened = true
      }
    })
    try {
      late.reason = await settleAfterClose(host, sessionId, stillClosed, settle)
      return late.reason === null
    } finally {
      unsubscribe()
    }
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    skipBotHandover: retry,
    beforeBotHandover: dropping ? beforeBotHandover : undefined,
    evictedBy: 'bot-chat-close-requested',
    closesHeldTab: true,
    admitClose: (work) => {
      if (work.state !== 'idle') {
        late.reason = work.state === 'busy' ? WORKING : UNKNOWN
        return false
      }
      if (retry) {
        // Settle in the session lane without stopping an agent or retiring the tab a second time.
        late.reason = work.sessionId === sessionId ? settle() : CHANGED
        return false
      }
      late.reason = checkClose()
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
  if ((retry || outcome.stopped) && place(sessionId) === 'closed' && !late.reason) {
    return { chatId, title, status: 'closed' }
  }
  // A message that landed after the agent stopped started it again.
  const cameBack = host.hasSession(sessionId) || host.reads.agentStarting(sessionId)
  return refused(
    late.reason ??
      (cameBack ? CHANGED : 'Its agent stopped, but Orca could not close the chat. Try again.')
  )
}
