// Builds ConversationEvents for ExternalConversationSeam with unwatched fallback wired.
import {
  deliverBotSideChatWithReopen,
  runPostAcceptEffectSafely,
  type DeliveryBindingMode,
  type EarlyClosedTabBaseline
} from './bot-closed-tab-reopen'
import { fetchAskerImages } from './connector-asker-images'
import { chatTurnFacts, sessionProviderOf, watchChatNews } from './external-conversation-chat'
import type { ConversationChain } from './external-conversation-chain'
import type { ChatDeliveries, LinkableChat } from './external-conversation-chat-delivery'
import { chatPromptFacts } from './external-conversation-chat-prompts'
import { ConversationEvents } from './external-conversation-events'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import { recordLastTurn } from './external-conversation-last-turn'
import { findLink } from './external-conversation-links'
import { labelLink } from './external-conversation-link-writes'
import { chatPromptReads } from './external-conversation-prompt-standing'
import { leadOf } from './external-conversation-turn-state'
import {
  conversationId,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'
import { conversationWorkerActivities } from './external-conversation-workers'
import { handleUnwatchedLocalTurnEnd } from './local-turn-reply-queue'

export function followUnwatchedSeam(
  deps: Pick<ExternalConversationSeamDeps, 'store' | 'enqueueLocalTurnReply'>,
  chatDeliveries: ChatDeliveries,
  chatHost: ExternalConversationSeamDeps['unwatchedChatHost'],
  signal: AbortSignal,
  track?: (paneKey: string, work: Promise<unknown>) => void
): void {
  const { store, enqueueLocalTurnReply } = deps
  chatDeliveries.followUnwatched(
    chatHost,
    enqueueLocalTurnReply
      ? (news, origin) =>
          handleUnwatchedLocalTurnEnd({ store, news, origin, signal, enqueueLocalTurnReply, track })
      : undefined
  )
}

export function createSeamEvents(
  deps: ExternalConversationSeamDeps,
  chatDeliveries: ChatDeliveries,
  signal: AbortSignal,
  host: ExternalConversationHost,
  promptsAudience: () => boolean,
  trackUnwatched?: (paneKey: string, work: Promise<unknown>) => void
): ConversationEvents {
  const facts = chatTurnFacts(host.chat, deps.store, (id) => chatDeliveries.pending(id))
  return new ConversationEvents({
    store: deps.store,
    readHookRow: deps.readHookRow,
    onAgentPaneChange: deps.onAgentPaneChange,
    agentOf: (id) => sessionProviderOf(host.chat, id),
    ...chatPromptReads(host.chat),
    onChatNews: (fn, onPlan) => (host.chat ? watchChatNews(host.chat, fn, onPlan) : () => {}),
    onWatchDisposed: () =>
      followUnwatchedSeam(
        deps,
        chatDeliveries,
        host.chat ?? deps.unwatchedChatHost,
        signal,
        trackUnwatched
      ),
    chatTurnOrigin: (id, at) => chatDeliveries.origin(id, at),
    ...(deps.actsForOf ? { actsForOf: deps.actsForOf } : {}),
    chatTurnDelivered: facts.delivered,
    runningTurnReported: facts.reported,
    chatTurnDelivery: (id, at) => chatDeliveries.started(id, at),
    chatTurnWaiting: (id) => chatDeliveries.waiting(id),
    workLinks: async (link) => (await host.bots?.workLinks(link)) ?? [],
    workerActivities: (links, opts) => conversationWorkerActivities(host, links, opts),
    promptsAudience,
    mirrorTurn: (id) => deps.slackMirror?.()?.turnEnded(id) ?? null,
    replyFill: () => deps.replyFill?.() ?? null,
    enqueueLocalTurnReply: deps.enqueueLocalTurnReply,
    ...(deps.onTurnEndSettled ? { turnEndSettled: deps.onTurnEndSettled } : {}),
    ...chatPromptFacts(host.chat),
    ...HOST_CLOCK
  })
}

/** Read-only snapshot of scoped seam activity and generation tokens for close admission. */
export function captureSeamCloseSnapshot(input: {
  deps: Pick<ExternalConversationSeamDeps, 'readHookRow' | 'hasPendingReplyOutbox'>
  chain: ConversationChain
  chatDeliveries: ChatDeliveries
  unwatchedSettling: { has: (paneKey: string) => boolean }
  events: ConversationEvents | null
  aborted: boolean
  conversationTurn: boolean
  key: ConversationKey
  sessionId: string
  paneKey: string
}) {
  const {
    deps,
    chain,
    chatDeliveries,
    unwatchedSettling,
    events,
    aborted,
    key,
    sessionId,
    paneKey
  } = input
  const ready = !aborted
  const row = deps.readHookRow(paneKey)
  const hookBusy = Boolean(row && (row.state !== 'done' || leadOf(row).state !== 'done'))
  const idle =
    ready &&
    !chain.hasPending(conversationId(key)) &&
    !chatDeliveries.hasActivity(sessionId) &&
    !unwatchedSettling.has(paneKey) &&
    !(events?.turnBusy(paneKey) ?? false) &&
    (events?.replyTarget(paneKey)?.turnId ?? null) === null &&
    !(events?.hasPendingActivity(paneKey, key) ?? false) &&
    !input.conversationTurn &&
    !hookBusy &&
    !(deps.hasPendingReplyOutbox?.({ sessionId, conversation: key }) ?? false)
  return {
    ready,
    idle,
    deliveryGeneration: chatDeliveries.generationOf(sessionId),
    deliveryClearCount: chatDeliveries.clearCount
  }
}

/** Runs image loading, binding-guarded dispatch, and defensive post-accept reconciliation/reopen. */
export function deliverSeamChatTurn(input: {
  deps: ExternalConversationSeamDeps
  chatDeliveries: ChatDeliveries
  host: ExternalConversationHost
  key: ConversationKey
  chat: LinkableChat
  message: ConnectorMessage & { deliveryId: string }
  signal: AbortSignal
  binding: DeliveryBindingMode
  earlyBaseline?: EarlyClosedTabBaseline | null
}): Promise<Delivery> {
  const { deps, chatDeliveries, host, key, chat, message, signal, binding, earlyBaseline } = input
  const { store, askerImages } = deps
  const { bots, chat: chatHostRef, account } = host
  return deliverBotSideChatWithReopen({
    store,
    bots,
    chatHost: chatHostRef,
    key,
    chat,
    binding,
    signal,
    earlyBaseline,
    fetchImages: (live) =>
      fetchAskerImages(
        askerImages,
        chat,
        key,
        message,
        signal,
        sessionProviderOf(live, chat.sessionId)
      ),
    dispatch: async (live, images, bindingValid) => {
      const latest = findLink(store, key)
      if (account && latest && latest.link.account !== account && bindingValid()) {
        labelLink(store, latest, account)
      }
      const delivered = await chatDeliveries.deliver(
        live,
        key,
        { ...chat, account },
        { ...message, signal, bindingValid, ...(images.length > 0 ? { images } : {}) }
      )
      if (message.reply) {
        runPostAcceptEffectSafely(chat.sessionId, 'reply-admitted notification', () => {
          deps.replyAdmitted?.(chat.sessionId)
        })
      }
      if (delivered.outcome !== 'refused') {
        runPostAcceptEffectSafely(chat.sessionId, 'last-turn update', () => {
          if (bindingValid()) {
            recordLastTurn(deps, key, 'conversation', {
              worktreeId: chat.worktreeId,
              sshHostId: null
            })
          }
        })
      }
      return delivered
    }
  })
}
