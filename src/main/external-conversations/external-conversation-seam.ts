import type {
  ConnectorAsker,
  ConnectorAnswer
} from '../../shared/connectors/connector-cloud-contract'
import { slackChannelPlaceOf, type SlackPlace } from '../../shared/connectors/slack-place'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { nameLinkedPlace } from './external-conversation-place'
import { isBotAgent } from '../../shared/bot-types'
import {
  type ConversationChatHost,
  chatTurnFacts,
  runningTurnAnswerDeliveryId,
  sessionProviderOf,
  watchChatNews
} from './external-conversation-chat'
import { answerConversation } from './external-conversation-answer'
import { chatPromptFacts } from './external-conversation-chat-prompts'
import { botChatFor } from './external-conversation-bots'
import {
  ChatDeliveries,
  linkedChat,
  type LinkableChat
} from './external-conversation-chat-delivery'
import { cancelConversation } from './external-conversation-cancel'
import { resumeRefusal } from './external-conversation-resume'
import { ConversationChain, type QueuedWork } from './external-conversation-chain'
import { GoneChats } from './external-conversation-gone-chats'
import { ConversationEvents, type ConversationWatchListener } from './external-conversation-events'
import { WatchAudiences } from './external-conversation-watch-audiences'
import { conversationOwnsTurn } from './external-conversation-chat-turns'
import { conversationWorkerActivities } from './external-conversation-workers'
import { chatPromptReads } from './external-conversation-prompt-standing'
import type { DeliveryReceipts } from './external-conversation-delivery-receipts'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import {
  findLink,
  findLinkForSession,
  findConversationChat,
  type LinkedConversation
} from './external-conversation-links'
import {
  noteOpaqueSlackPlace,
  readSlackPlace,
  writeChatLink
} from './external-conversation-link-writes'
import {
  conversationId,
  type ConnectorMessage,
  type ConnectorStartInput,
  refused,
  type ConversationKey,
  type ConversationStart,
  type Delivery
} from './external-conversation-types'

import { fetchAskerImages } from './connector-asker-images'
import { recordAdmittedTurn, recordLastTurn } from './external-conversation-last-turn'
export type { ExternalConversationSeamDeps } from './external-conversation-host'

/** One enabled period: disabling settles queued work and aborts running work at its next boundary. */
export class ExternalConversationSeam {
  private readonly abort = new AbortController()
  readonly signal = this.abort.signal
  private readonly chain = new ConversationChain(this.abort.signal)
  /** Runs `work` in the conversation's queue after its deliveries; a Stop settles it or aborts it. */
  readonly queued = (key: ConversationKey, work?: QueuedWork): Promise<Delivery> =>
    this.chain.after(conversationId(key), work)
  private readonly linked = new Map<string, { key: ConversationKey; worktreeId: string }>()
  private readonly chatDeliveries = new ChatDeliveries((...link) => this.linkChat(...link))
  /** Built by the first watcher, so an unwatched seam subscribes to nothing. */
  private events: ConversationEvents | null = null
  private readonly audiences = new WatchAudiences(() => this.deps.promptsAudience?.() === true)
  private readonly releaseRemovals: () => void
  /** Links whose chat was deleted: dropped, and the cloud told the thread is free. */
  readonly goneChats: GoneChats

  constructor(private readonly deps: ExternalConversationSeamDeps) {
    this.goneChats = new GoneChats({ ...deps, released: (dropped) => this.unlinked(dropped) })
    // Cancel removed-workspace lanes; surviving links distinguish same-path twins on other hosts.
    this.releaseRemovals = deps.onWorkspaceRemoved((worktreeId) => {
      for (const [id, { key, worktreeId: linkedTo }] of this.linked) {
        if (linkedTo === worktreeId && !findLink(this.deps.store, key)) {
          this.linked.delete(id)
          this.chain.cancel(id, 'agent_not_reachable')
        }
      }
    })
  }

  dispose(reason: 'connectors_disabled'): void {
    this.releaseRemovals()
    this.resetAccount()
    this.chatDeliveries.stopFollowing()
    this.abort.abort(reason)
  }

  /** Signed out or switched account: drop what the last account's cloud was shown; keep working. */
  resetAccount(): void {
    this.audiences.reset(this.events)
    this.chatDeliveries.clear()
  }

  answer(
    host: ExternalConversationHost,
    key: ConversationKey,
    promptId: string,
    answer: string | ConnectorAnswer
  ): Promise<Delivery> {
    const seam = { ...this.deps, events: this.events, send: this.send.bind(this) }
    return answerConversation(host, seam, key, {
      promptId,
      ...(typeof answer === 'string' ? { optionId: answer } : answer),
      signal: this.abort.signal
    })
  }

  /** Receipted like a send, so a retried delivery never cancels twice. */
  cancel(
    host: ExternalConversationHost,
    key: ConversationKey,
    id: string,
    turnId?: number
  ): Promise<Delivery> {
    const seam = { ...this.deps, chain: this.chain }
    const args = turnId === undefined ? [] : [turnId]
    // A Stop bound to a turn never lands on a later one.
    const turnIsCurrent = () =>
      turnId === undefined ||
      this.replyTarget(findLink(this.deps.store, key)?.link.paneKey ?? '')?.turnId === turnId
    return this.deps.receipts.run(key, id, 'connector.cancel', args, async () =>
      turnIsCurrent()
        ? cancelConversation(host, seam, key, this.abort.signal, turnIsCurrent)
        : refused('turn_not_running')
    )
  }

  /** Whether the chat's running turn is its conversation's, so workers it starts report there too: a
   *  turn the owner typed that the Slack mirror posted to the thread is the thread's ask as well. */
  conversationTurn(chats: ConversationChatHost | undefined, sessionId: string): boolean {
    const linked = findLinkForSession(this.deps.store, sessionId)
    return Boolean(
      linked &&
      (conversationOwnsTurn(linked.link, this.turnFacts(chats)) ||
        this.deps.slackMirror?.()?.turnPosted(sessionId))
    )
  }

  /** The single connector delivery the chat's running turn answers, if any. */
  turnAnswerDeliveryId = (chats: ConversationChatHost | undefined, sessionId: string) =>
    runningTurnAnswerDeliveryId(chats, sessionId, this.linkForSession(sessionId))

  linkForSession = (sessionId: string) => findLinkForSession(this.deps.store, sessionId)?.link

  private turnFacts = (chats: ConversationChatHost | undefined) =>
    chatTurnFacts(chats, this.deps.store, (id) => this.chatDeliveries.pending(id))

  /** Null unless a watch runs (replies need the connector) and the chat is linked. */
  replyTarget = (paneKey: string): ReturnType<ConversationEvents['replyTarget']> =>
    this.events?.replyTarget(paneKey) ?? null

  /** A snapshot of every linked conversation first, then its events; returns the release. */
  watch(host: ExternalConversationHost, listener: ConversationWatchListener): () => void {
    if (this.abort.signal.aborted) {
      throw new Error('connectors_disabled')
    }
    const events = (this.events ??= new ConversationEvents({
      store: this.deps.store,
      readHookRow: this.deps.readHookRow,
      onAgentPaneChange: this.deps.onAgentPaneChange,
      agentOf: (id) => sessionProviderOf(host.chat, id),
      ...chatPromptReads(host.chat),
      onChatNews: (listener) => (host.chat ? watchChatNews(host.chat, listener) : () => {}),
      onWatchDisposed: () => this.chatDeliveries.followUnwatched(host.chat),
      chatTurnOrigin: (sessionId, turnAt) => this.chatDeliveries.origin(sessionId, turnAt),
      ...(this.deps.actsForOf ? { actsForOf: this.deps.actsForOf } : {}),
      chatTurnDelivered: this.turnFacts(host.chat).delivered,
      runningTurnReported: this.turnFacts(host.chat).reported,
      chatTurnDelivery: (sessionId, turnAt) => this.chatDeliveries.started(sessionId, turnAt),
      chatTurnWaiting: (sessionId) => this.chatDeliveries.waiting(sessionId),
      workLinks: async (link) => (await host.bots?.workLinks(link)) ?? [],
      workerActivities: (links, options) => conversationWorkerActivities(host, links, options),
      promptsAudience: this.audiences.any,
      mirrorTurn: (sessionId) => this.deps.slackMirror?.()?.turnEnded(sessionId) ?? null,
      replyFill: () => this.deps.replyFill?.() ?? null,
      ...chatPromptFacts(host.chat),
      ...HOST_CLOCK
    }))
    this.chatDeliveries.stopFollowing()
    return this.audiences.watch(host, listener, (heard) => events.watch(heard), this.deps.watched)
  }

  /** A turn end held for the owner's Slack posts, told now; false while nothing watches. */
  tellTurnEnd = (event: Parameters<ConversationEvents['tell']>[0]): boolean =>
    this.events?.tell(event) ?? false

  /** A bot's conversation is a native chat, which starts whether or not status hooks are on. */
  async start(
    host: ExternalConversationHost,
    key: ConversationKey,
    deliveryId: string,
    input: ConnectorStartInput
  ): Promise<ConversationStart> {
    const { agent, target, prompt, ...message } = input
    const initial = await this.deps.receipts.run(
      key,
      deliveryId,
      'connector.start',
      [agent, target, prompt],
      () =>
        this.chain.enqueue(conversationId(key), async (signal) => {
          if (!isBotAgent(agent)) {
            return refused('unsupported_agent')
          }
          const delivered = { ...message, text: prompt, deliveryId }
          const chat = await botChatFor(this.deps.store, host.bots, key, target, delivered, signal)
          return 'outcome' in chat ? chat : this.deliverToChat(host, key, chat, delivered, signal)
        })
    )
    return { conversation: key, initial }
  }

  send(
    host: ExternalConversationHost,
    key: ConversationKey,
    deliveryId: string,
    message: ConnectorMessage
  ): Promise<Delivery> {
    const id = conversationId(key)
    return this.deps.receipts.run(key, deliveryId, 'connector.send', [message.text], () => {
      const queued = findLink(this.deps.store, key)
      if (queued) {
        this.linked.set(id, { key, worktreeId: queued.workspace.worktreeId })
      }
      return this.chain.enqueue(id, async (signal) => {
        const linked = findLink(this.deps.store, key)
        if (!linked) {
          throw new Error('external_conversation_not_found')
        }
        const delivered = await this.deliver(host, key, linked, { ...message, deliveryId }, signal)
        return this.goneChats.settle(key, delivered)
      })
    })
  }

  /** Its delivery receipts: what an earlier process's received delivery came to (never run again),
   *  and the receipts a batch's later sends settle through (connector-delivery-batches). */
  get receipts(): DeliveryReceipts {
    return this.deps.receipts
  }

  /** The chat a conversation is linked to on this host, if any. */
  linkedChat = (key: ConversationKey, botId?: string) =>
    findConversationChat(this.deps.store, key, botId)

  /** Resolved Slack coordinates for a linked conversation (persisted `slackPlace` or parsed `externalId`). */
  slackPlaceOf = (key: ConversationKey): SlackPlace | null => readSlackPlace(this.deps.store, key)

  /** Records validated Slack coordinates once on an existing opaque Slack link; false when unchanged. */
  noteSlackPlace = (key: ConversationKey, place: SlackPlace | null): boolean =>
    !this.abort.signal.aborted && noteOpaqueSlackPlace(this.deps, key, place)

  /**
   * Links an event's conversation to the chat its automation run already started, as a delivery would:
   * the turn's replies and final message go to the event's thread. False once connectors are off.
   */
  adoptRun(key: ConversationKey, chat: LinkableChat, text: string): boolean {
    if (this.abort.signal.aborted) {
      return false
    }
    try {
      this.chatDeliveries.adopt(key, chat, text)
    } catch (error) {
      console.warn('[connectors] could not link an automation run to its thread', error)
      return false
    }
    this.linked.set(conversationId(key), { key, worktreeId: chat.worktreeId })
    return true
  }

  /** Links a conversation to an existing native chat, which runs only on this host. */
  linkChat(key: ConversationKey, chat: LinkableChat, text?: string, asker?: ConnectorAsker): void {
    const fresh = findLink(this.deps.store, key) === null
    const written = writeChatLink(this.deps.store, key, chat, text)
    const linked = (asker && this.deps.slackMirror?.()?.opened(written, asker, fresh)) || written
    const kept = !linked ? findLink(this.deps.store, key) : null
    if (linked) {
      this.events?.linked(linked, this.deps.actsForOf?.(chat.sessionId))
      this.deps.onLinked?.()
    } else if (kept) {
      this.events?.delivered(kept.link)
    }
    const place = asker?.place ?? slackChannelPlaceOf(key, chat.slackPlace)
    if (place && chat.bot) {
      void nameLinkedPlace(this.deps, key, chat.bot.botId, place, this.abort.signal, asker)
    }
  }

  /** Which side began the chat's latest turn, as its host admitted the message. */
  messageAdmitted(message: AdmittedMessage): void {
    if (recordAdmittedTurn(this.deps, message, this.abort.signal)) {
      this.deps.slackMirror?.()?.admitted(message)
    }
  }

  private unlinked(dropped: LinkedConversation): void {
    this.linked.delete(conversationId(dropped.link))
    this.events?.unlinked(dropped)
    this.deps.onLinked?.()
  }

  private async deliverToChat(
    host: ExternalConversationHost,
    key: ConversationKey,
    chat: LinkableChat,
    message: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal
  ): Promise<Delivery> {
    this.linked.set(conversationId(key), { key, worktreeId: chat.worktreeId })
    // A bot's request (and any carried follow-ups) may list images; they go with its words.
    const agent = sessionProviderOf(host.chat, chat.sessionId)
    const images = await fetchAskerImages(this.deps.askerImages, chat, key, message, signal, agent)
    const payload = { ...message, signal, ...(images.length > 0 ? { images } : {}) }
    const delivered = await this.chatDeliveries.deliver(host.chat, key, chat, payload)
    if (message.reply) {
      this.deps.replyAdmitted?.(chat.sessionId)
    }
    if (delivered.outcome !== 'refused') {
      const loc = { worktreeId: chat.worktreeId, sshHostId: null }
      recordLastTurn(this.deps, key, 'conversation', loc)
    }
    return delivered
  }

  private async deliver(
    host: ExternalConversationHost,
    key: ConversationKey,
    { workspace, link }: LinkedConversation,
    message: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal
  ): Promise<Delivery> {
    const chat = link.bot
      ? await botChatFor(this.deps.store, host.bots, key, link.bot, message, signal)
      : linkedChat(workspace.worktreeId, link)
    return 'outcome' in chat
      ? chat
      : ((await resumeRefusal(message, host.chat, chat.sessionId, { workspace, link })) ??
          this.deliverToChat(host, key, chat, message, signal))
  }
}
