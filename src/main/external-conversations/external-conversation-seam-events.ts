// Builds ConversationEvents for ExternalConversationSeam with unwatched fallback wired.
import { chatTurnFacts, sessionProviderOf, watchChatNews } from './external-conversation-chat'
import type { ChatDeliveries } from './external-conversation-chat-delivery'
import { chatPromptFacts } from './external-conversation-chat-prompts'
import { ConversationEvents } from './external-conversation-events'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import { chatPromptReads } from './external-conversation-prompt-standing'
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
