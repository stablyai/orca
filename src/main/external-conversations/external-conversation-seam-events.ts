import {
  type ConversationChatHost,
  type chatTurnFacts,
  sessionProviderOf,
  watchChatNews
} from './external-conversation-chat'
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

export function createSeamConversationEvents(params: {
  deps: ExternalConversationSeamDeps
  host: ExternalConversationHost
  chatDeliveries: ChatDeliveries
  promptsAudience: () => boolean
  turnFacts: (chats: ConversationChatHost | undefined) => ReturnType<typeof chatTurnFacts>
}): ConversationEvents {
  const { deps, host, chatDeliveries, promptsAudience, turnFacts } = params
  return new ConversationEvents({
    store: deps.store,
    readHookRow: deps.readHookRow,
    onAgentPaneChange: deps.onAgentPaneChange,
    agentOf: (id) => sessionProviderOf(host.chat, id),
    ...chatPromptReads(host.chat),
    onChatNews: (listener) => (host.chat ? watchChatNews(host.chat, listener) : () => {}),
    onWatchDisposed: () => chatDeliveries.followUnwatched(host.chat),
    chatTurnOrigin: (sessionId, turnAt) => chatDeliveries.origin(sessionId, turnAt),
    ...(deps.actsForOf ? { actsForOf: deps.actsForOf } : {}),
    chatTurnDelivered: turnFacts(host.chat).delivered,
    runningTurnReported: turnFacts(host.chat).reported,
    chatTurnDelivery: (sessionId, turnAt) => chatDeliveries.started(sessionId, turnAt),
    chatTurnWaiting: (sessionId) => chatDeliveries.waiting(sessionId),
    workLinks: async (link) => (await host.bots?.workLinks(link)) ?? [],
    workerActivities: (links, options) => conversationWorkerActivities(host, links, options),
    promptsAudience,
    mirrorTurn: (sessionId) => deps.slackMirror?.()?.turnEnded(sessionId) ?? null,
    replyFill: () => deps.replyFill?.() ?? null,
    ...chatPromptFacts(host.chat),
    ...HOST_CLOCK
  })
}
