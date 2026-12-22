// Builds ConversationEvents for ExternalConversationSeam with unwatched fallback wired.
import { hydrateOpenAsyncQuestion } from './external-conversation-async-questions'
import { chatTurnFacts, sessionProviderOf, watchChatNews } from './external-conversation-chat'
import type { ChatDeliveries } from './external-conversation-chat-delivery'
import { chatPromptFacts } from './external-conversation-chat-prompts'
import { ConversationEvents } from './external-conversation-events'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import { allLinks } from './external-conversation-links'
import { chatPromptReads } from './external-conversation-prompt-standing'
import { conversationWorkerActivities } from './external-conversation-workers'
import { handleUnwatchedLocalTurnEnd } from './local-turn-reply-queue'

export function followUnwatchedSeam(
  deps: Pick<ExternalConversationSeamDeps, 'store' | 'enqueueLocalTurnReply'>,
  chatDeliveries: ChatDeliveries,
  chatHost: ExternalConversationSeamDeps['unwatchedChatHost'],
  signal: AbortSignal
): void {
  const { store, enqueueLocalTurnReply } = deps
  chatDeliveries.followUnwatched(
    chatHost,
    enqueueLocalTurnReply
      ? (news, origin) =>
          handleUnwatchedLocalTurnEnd({ store, news, origin, signal, enqueueLocalTurnReply })
      : undefined
  )
}

export function createSeamEvents(
  deps: ExternalConversationSeamDeps,
  chatDeliveries: ChatDeliveries,
  signal: AbortSignal,
  host: ExternalConversationHost,
  promptsAudience: () => boolean
): ConversationEvents {
  const facts = chatTurnFacts(host.chat, deps.store, (id) => chatDeliveries.pending(id))
  return new ConversationEvents({
    store: deps.store,
    readHookRow: deps.readHookRow,
    onAgentPaneChange: deps.onAgentPaneChange,
    agentOf: (id) => sessionProviderOf(host.chat, id),
    ...chatPromptReads(host.chat),
    onChatNews: (fn) => (host.chat ? watchChatNews(host.chat, fn) : () => {}),
    onWatchDisposed: () =>
      followUnwatchedSeam(deps, chatDeliveries, host.chat ?? deps.unwatchedChatHost, signal),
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
    hydrateAsyncQuestions: (onHydrated) => {
      let cancelled = false
      const controller = new AbortController()
      const onAbort = () => {
        cancelled = true
        controller.abort()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      void (async () => {
        const chat = host.chat?.current() ?? (await host.chat?.ensure().catch(() => null)) ?? null
        if (!chat || cancelled || signal.aborted) {
          return
        }
        const bySession = new Map<string, string[]>()
        for (const { link } of [...allLinks(deps.store)].toReversed()) {
          if (!chat.publishedWork?.(link.sessionId)) {
            const panes = bySession.get(link.sessionId) ?? []
            panes.push(link.paneKey)
            bySession.set(link.sessionId, panes)
          }
        }
        for (const [sessionId, panes] of bySession) {
          if (cancelled || signal.aborted) {
            return
          }
          if (await hydrateOpenAsyncQuestion(chat, sessionId, controller.signal)) {
            if (!cancelled && !signal.aborted) {
              panes.forEach(onHydrated)
            }
          }
        }
      })()
      return () => {
        cancelled = true
        signal.removeEventListener('abort', onAbort)
        controller.abort()
      }
    },
    ...HOST_CLOCK
  })
}
