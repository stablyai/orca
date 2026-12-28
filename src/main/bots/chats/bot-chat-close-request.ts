// `orca bot chats close`: closes one of a bot's side chats on request, the way a finished one closes on
// its own: its agent stops, its history stays and `orca bot chats open` brings it back.
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeOfSession } from '#shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type { BotChatCloseOutcome } from '#shared/bots/chats/bot-chat-row'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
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
import { createConnectorChatCloseGuard } from '../../external-conversations/connector-chat-close'
import { isThreadLinkedChat, sideChatOwesNothingSync } from './bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from './bot-finished-chat-eligibility'
import { sideChatBoundAutomations } from '../runs/bot-side-chat-handover'
import { chatPersonOf } from '../team-share/chat-tab-person'

const WORKING = 'It is working, has a message waiting, or waits for an answer.'
const UNKNOWN = 'Orca cannot tell yet whether it is working. Try again.'
const CHANGED = 'It changed while it was being closed. Try again.'
const LINKED = 'It answers a conversation in another app, such as Slack.'
const AMBIGUOUS_LINK = 'It is linked to more than one external conversation.'

export type CloseBotChatRequestOptions = {
  /** Opt into closing idle owner side chats bound to external conversations. */
  allowConnector?: boolean
}

/** Closes `chatId`, or leaves it open and says why. `askingChatId` is the chat the request came from. */
export async function closeBotChatOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  askingChatId?: string,
  options?: CloseBotChatRequestOptions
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
    isBotBackgroundRun(runtime.lookAround, resolved.record)
  ) {
    return { chatId, title: null, status: 'refused', reason: `${bot.name} has no such chat here.` }
  }
  if (host.deps.store.readOnly) {
    throw new Error('Orca cannot close chats on this computer right now.')
  }
  const { sessionId } = resolved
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
  const connectorGuard =
    options?.allowConnector === true
      ? createConnectorChatCloseGuard({
          runtime,
          host,
          sessionId,
          chatIds,
          reasons: {
            working: WORKING,
            unknown: UNKNOWN,
            changed: CHANGED,
            linked: LINKED,
            ambiguous: AMBIGUOUS_LINK
          }
        })
      : null

  try {
    /** Why it must stay open, from facts that can be read again right before its agent stops. */
    const keptOpenBecause = (): string | null => {
      if (getStructuredAgentSessionHost() !== host) {
        return CHANGED
      }
      const liveBot = runtime.bots.list().find((entry) => entry.id === bot.id)
      if (!liveBot) {
        return CHANGED
      }
      if (botHomeOfSession(liveBot, rootId, createChatOrcaSessionIdResolver(store)) !== null) {
        return 'It is a Home Chat.'
      }
      if (
        resolveStructuredWorkerIdentityForSession(sessionId, runtime.getExistingOrchestrationDb())
      ) {
        return 'It is a worker.'
      }
      if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(rootId)) {
        return 'It belongs to a group chat.'
      }
      const { starter, tab } = chatPersonOf(runtime, runtime.bots.list(), sessionId)
      if (starter !== 'owner' || tab !== 'owner') {
        return "It is a teammate's chat."
      }
      if (runtime.parts.chats.chatTabPeople(sessionId).some((person) => person !== 'owner')) {
        return 'A teammate has it open.'
      }
      const connectorReason = connectorGuard
        ? connectorGuard.checkSync(liveBot)
        : isThreadLinkedChat(runtime, chatIds)
          ? LINKED
          : null
      if (connectorReason) {
        return connectorReason
      }
      if (
        sideChatBoundAutomations(runtime.listAutomations?.() ?? [], bot.id, matchIds).length > 0
      ) {
        return 'An automation runs in it.'
      }
      if (!sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)) {
        return 'It has running workers, unread mail or an unanswered request.'
      }
      const status = host.readStatusSummary(sessionId)
      if (status?.status === 'attention' || status?.awaitsAnswer || status?.usageLimitContinue) {
        return WORKING
      }
      return host.reads.subscriberCount(sessionId) > 0 ? 'Someone is looking at it.' : null
    }

    if (
      askingChatId &&
      isOrcaSessionId(askingChatId) &&
      canonicalOrcaSessionId(askingChatId, store) === rootId
    ) {
      return refused('It is the chat you are asking from.')
    }
    const place = sessionTabPlaceCheck(store)
    if (place(sessionId) === 'closed') {
      return { chatId, title, status: 'already-closed' }
    }
    const reason = keptOpenBecause()
    if (reason) {
      return refused(reason)
    }
    const itemsRev = runtime.botItems?.itemWrites?.value
    try {
      const items = await runtime.botItems?.existingStore?.()
      if (items && (await items.openInChats(bot.id, chatIds, 1)).total > 0) {
        return refused('It has open items.')
      }
    } catch {
      return refused('Orca could not read its items. Try again.')
    }
    if (await hasQueuedRecoverableSubmission(host, sessionId)) {
      return refused(WORKING)
    }
    if (connectorGuard?.isLinked()) {
      let durableReason: string | null
      try {
        durableReason = await connectorGuard.checkDurable()
      } catch {
        durableReason = UNKNOWN
      }
      if (durableReason) {
        return refused(durableReason)
      }
      const postDurableReason = keptOpenBecause()
      if (postDurableReason) {
        return refused(postDurableReason)
      }
    }
    const late: { reason: string | null } = { reason: UNKNOWN }
    const outcome = await closeStructuredAgentSessionChild(sessionId, {
      runtime,
      evictedBy: 'bot-chat-close-requested',
      closesHeldTab: true,
      admitClose: (work) => {
        const live = resolveLineageRunningSession(store, sessionId)
        const same = live.kind === 'here' && live.sessionId === sessionId
        late.reason =
          work.state !== 'idle'
            ? work.state === 'busy'
              ? WORKING
              : UNKNOWN
            : !same || runtime.botItems?.itemWrites?.value !== itemsRev
              ? CHANGED
              : keptOpenBecause()
        return late.reason === null
      }
    })
    if (outcome.stopped && place(sessionId) === 'closed') {
      return { chatId, title, status: 'closed' }
    }
    // A message that landed after the agent stopped started it again.
    const cameBack = host.hasSession(sessionId) || host.reads.agentStarting(sessionId)
    return refused(
      late.reason ??
        (cameBack ? CHANGED : 'Its agent stopped, but Orca could not close the chat. Try again.')
    )
  } finally {
    connectorGuard?.dispose()
  }
}
