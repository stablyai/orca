// Builds ConversationEvents for ExternalConversationSeam with unwatched fallback wired.
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { slackChannelPlaceOf } from '../../shared/connectors/slack-place'
import { botChatFor } from './external-conversation-bots'
import { fetchAskerImages } from './connector-asker-images'
import { chatTurnFacts, sessionProviderOf, watchChatNews } from './external-conversation-chat'
import {
  linkedChat,
  type ChatDeliveries,
  type LinkableChat
} from './external-conversation-chat-delivery'
import { chatPromptFacts } from './external-conversation-chat-prompts'
import { ConversationEvents } from './external-conversation-events'
import { unlinkedByRelink } from './external-conversation-gone-chats'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import { recordLastTurn } from './external-conversation-last-turn'
import { writeChatLink } from './external-conversation-link-writes'
import {
  findLink,
  findLinkForSession,
  type LinkedConversation
} from './external-conversation-links'
import { nameLinkedPlace } from './external-conversation-place'
import { chatPromptReads } from './external-conversation-prompt-standing'
import { resumeRefusal } from './external-conversation-resume'
import { leadOf } from './external-conversation-turn-state'
import {
  conversationId,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'
import { conversationWorkerActivities } from './external-conversation-workers'
import { handleUnwatchedLocalTurnEnd } from './local-turn-reply-queue'

export async function deliverSeamToChat(
  params: {
    deps: Pick<ExternalConversationSeamDeps, 'askerImages' | 'replyAdmitted' | 'store' | 'onLinked'>
    chatDeliveries: Pick<ChatDeliveries, 'deliver'>
    linked: Map<string, { key: ConversationKey; worktreeId: string }>
  },
  host: ExternalConversationHost,
  key: ConversationKey,
  chat: LinkableChat,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery> {
  params.linked.set(conversationId(key), { key, worktreeId: chat.worktreeId })
  const agent = sessionProviderOf(host.chat, chat.sessionId)
  const images = await fetchAskerImages(params.deps.askerImages, chat, key, message, signal, agent)
  const payload = { ...message, signal, ...(images.length > 0 ? { images } : {}) }
  const delivered = await params.chatDeliveries.deliver(host.chat, key, chat, payload)
  if (message.reply) {
    params.deps.replyAdmitted?.(chat.sessionId)
  }
  if (delivered.outcome !== 'refused') {
    recordLastTurn(params.deps, key, 'conversation', {
      worktreeId: chat.worktreeId,
      sshHostId: null
    })
  }
  return delivered
}

export async function deliverSeamLinked(
  params: {
    deps: Pick<ExternalConversationSeamDeps, 'askerImages' | 'replyAdmitted' | 'store' | 'onLinked'>
    chatDeliveries: Pick<ChatDeliveries, 'deliver'>
    linked: Map<string, { key: ConversationKey; worktreeId: string }>
  },
  host: ExternalConversationHost,
  key: ConversationKey,
  { workspace, link }: LinkedConversation,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery> {
  const chat = link.bot
    ? await botChatFor(params.deps.store, host.bots, key, link.bot, message, signal)
    : linkedChat(workspace.worktreeId, link)
  return 'outcome' in chat
    ? chat
    : ((await resumeRefusal(message, host.chat, chat.sessionId, { workspace, link })) ??
        deliverSeamToChat(params, host, key, chat, message, signal))
}

/** Attaches a freshly persisted link to live watches, adopting any in-flight native turn. */
export function attachExistingSeamLink(
  params: {
    signal: AbortSignal
    deps: Pick<ExternalConversationSeamDeps, 'readHookRow' | 'actsForOf' | 'onLinked'>
    chatDeliveries: Pick<ChatDeliveries, 'markDelivered'>
    linked: Map<string, { key: ConversationKey; worktreeId: string }>
    events: Pick<ConversationEvents, 'linked'> | null
  },
  workspace: LinkedConversation['workspace'],
  link: ExternalConversationLink,
  options?: { adoptInFlightTurn?: boolean }
): void {
  if (params.signal.aborted) {
    return
  }
  const key = { source: link.source, externalId: link.externalId }
  const row = options?.adoptInFlightTurn ? params.deps.readHookRow(link.paneKey) : null
  if (row?.structuredHost && leadOf(row).state !== 'done') {
    params.chatDeliveries.markDelivered(link.sessionId, key)
  }
  params.linked.set(conversationId(key), { key, worktreeId: workspace.worktreeId })
  params.events?.linked({ workspace, link }, params.deps.actsForOf?.(link.sessionId))
  params.deps.onLinked?.()
}

export function linkSeamChat(
  params: {
    signal: AbortSignal
    deps: ExternalConversationSeamDeps
    events: Pick<ConversationEvents, 'linked' | 'delivered'> | null
  },
  key: ConversationKey,
  chat: LinkableChat,
  text?: string,
  asker?: ConnectorAsker
): void {
  const { deps, events, signal } = params
  const fresh = findLink(deps.store, key) === null
  const dropped = unlinkedByRelink(deps.store, key, chat)
  const written = writeChatLink(deps.store, key, chat, text)
  dropped.forEach((d) => deps.onUnlinked?.(d))
  const linked = (asker && deps.slackMirror?.()?.opened(written, asker, fresh)) || written
  const kept = !linked ? findLink(deps.store, key) : null
  if (linked) {
    events?.linked(linked, deps.actsForOf?.(chat.sessionId))
    deps.onLinked?.()
  } else if (kept) {
    events?.delivered(kept.link)
  }
  const place = asker?.place ?? slackChannelPlaceOf(key, chat.slackPlace)
  if (place && chat.bot) {
    void nameLinkedPlace(deps, key, chat.bot.botId, place, signal, asker)
  }
}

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
      : undefined,
    (sessionId) => findLinkForSession(store, sessionId)?.link
  )
}

export function createSeamEvents(
  deps: ExternalConversationSeamDeps,
  chatDeliveries: ChatDeliveries,
  signal: AbortSignal,
  host: ExternalConversationHost,
  promptsAudience: () => boolean
): ConversationEvents {
  const facts = chatTurnFacts(host.chat, deps.store, (id, key) => chatDeliveries.pending(id, key))
  return new ConversationEvents({
    store: deps.store,
    readHookRow: deps.readHookRow,
    onAgentPaneChange: deps.onAgentPaneChange,
    agentOf: (id) => sessionProviderOf(host.chat, id),
    ...chatPromptReads(host.chat),
    onChatNews: (fn, onPlan) => (host.chat ? watchChatNews(host.chat, fn, onPlan) : () => {}),
    onWatchDisposed: () =>
      followUnwatchedSeam(deps, chatDeliveries, host.chat ?? deps.unwatchedChatHost, signal),
    chatTurnOrigin: (id, at, key) => chatDeliveries.origin(id, at, key),
    ...(deps.actsForOf ? { actsForOf: deps.actsForOf } : {}),
    chatTurnDelivered: facts.delivered,
    runningTurnReported: facts.reported,
    chatTurnDelivery: (id, at) => chatDeliveries.started(id, at),
    chatTurnWaiting: (id) => chatDeliveries.waiting(id),
    workLinks: async (link) => (await host.bots?.workLinks(link)) ?? [],
    workerActivities: (links, opts) => conversationWorkerActivities(host, links, opts),
    promptsAudience,
    mirrorTurn: (id, key) => deps.slackMirror?.()?.turnEnded(id, key) ?? null,
    replyFill: () => deps.replyFill?.() ?? null,
    enqueueLocalTurnReply: deps.enqueueLocalTurnReply,
    ...(deps.onTurnEndSettled ? { turnEndSettled: deps.onTurnEndSettled } : {}),
    ...chatPromptFacts(host.chat),
    ...HOST_CLOCK
  })
}
