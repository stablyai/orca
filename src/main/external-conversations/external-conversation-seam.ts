import type {
  ConnectorAsker,
  ConnectorAnswer
} from '../../shared/connectors/connector-cloud-contract'
import type { SlackPlace } from '../../shared/connectors/slack-place'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isBotAgent } from '../../shared/bot-types'
import * as chatHost from './external-conversation-chat'
import { answerConversation, type AnswerMeta } from './external-conversation-answer'
import * as aq from './external-conversation-async-questions'
import { botChatFor } from './external-conversation-bots'
import { ChatDeliveries, type LinkableChat } from './external-conversation-chat-delivery'
import { cancelConversation } from './external-conversation-cancel'
import { ConversationChain, type QueuedWork, type ReadyAsker } from './external-conversation-chain'
import { GoneChats, unlinkedOf } from './external-conversation-gone-chats'
import type { ConversationEvents, ConversationWatchListener } from './external-conversation-events'
import { WatchAudiences } from './external-conversation-watch-audiences'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { conversationOwnsTurn } from './external-conversation-turn-state'
import type { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type {
  ExternalConversationHost,
  ExternalConversationSeamDeps
} from './external-conversation-host'
import {
  findLink,
  findLinkForSession,
  findConversationChat,
  type LinkedConversation
} from './external-conversation-links'
import { noteOpaqueSlackPlace, readSlackPlace } from './external-conversation-link-writes'
import {
  conversationId,
  type ConnectorMessage,
  type ConnectorStartInput,
  refused,
  type ConversationKey,
  type ConversationStart,
  type Delivery
} from './external-conversation-types'

import { recordAdmittedTurn } from './external-conversation-last-turn'
import {
  attachExistingSeamLink,
  createSeamEvents,
  deliverSeamLinked,
  deliverSeamToChat,
  followUnwatchedSeam,
  linkSeamChat
} from './external-conversation-seam-events'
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
  private readonly chatDeliveries = new ChatDeliveries(
    (...link) => this.linkChat(...link),
    (sessionId) => this.events?.noteConversationReply(chatHost.chatPaneKey(sessionId))
  )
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
          this.deps.onUnlinked?.(unlinkedOf(key))
        }
      }
    })
    if (deps.unwatchedChatHost) {
      followUnwatchedSeam(deps, this.chatDeliveries, deps.unwatchedChatHost, this.abort.signal)
    }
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
    answer: string | ConnectorAnswer,
    meta?: AnswerMeta
  ): Promise<Delivery> {
    const seam = { ...this.deps, events: this.events, send: this.send.bind(this) }
    return answerConversation(host, seam, key, {
      promptId,
      ...(typeof answer === 'string' ? { optionId: answer } : answer),
      ...meta,
      signal: this.abort.signal
    })
  }

  /** Confirms a connector posted an interactive card for `promptId` in `key`. */
  promptShown(key: ConversationKey, promptId: string): void {
    const linked = findLink(this.deps.store, key)
    if (linked) {
      this.events?.confirmAsyncShown(linked.link.paneKey, promptId)
    }
  }

  /** Single-chat check for a still-open async question (in-memory first, one point read at rest). */
  openAsyncQuestion = (host: ExternalConversationHost, key: ConversationKey, promptId?: string) =>
    aq.openAsyncQuestionForConversation(host, this.deps.store, key, this.abort.signal, promptId)
  warmCloudPrompts = (host: ExternalConversationHost) =>
    aq.warmCloudAsyncQuestions(host, this.deps.store, this.abort.signal)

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
  conversationTurn(chats: chatHost.ConversationChatHost | undefined, sessionId: string): boolean {
    const linked = findLinkForSession(this.deps.store, sessionId)
    return Boolean(
      linked &&
      (conversationOwnsTurn(linked.link, this.turnFacts(chats)) ||
        this.deps.slackMirror?.()?.turnPosted(sessionId, linked.link))
    )
  }

  /** The single connector delivery the chat's running turn answers, if any. */
  turnAnswerDeliveryId = (chats: chatHost.ConversationChatHost | undefined, sessionId: string) =>
    chatHost.runningTurnAnswerDeliveryId(chats, sessionId, this.linkForSession(sessionId))
  linkForSession = (sessionId: string) => findLinkForSession(this.deps.store, sessionId)?.link
  private turnFacts = (chats: chatHost.ConversationChatHost | undefined) =>
    chatHost.chatTurnFacts(chats, this.deps.store, (id, key) =>
      this.chatDeliveries.pending(id, key)
    )
  replyTarget = (paneKey: string): ReturnType<ConversationEvents['replyTarget']> =>
    this.events?.replyTarget(paneKey) ?? null
  turnBusy = (paneKey: string): boolean => this.events?.turnBusy(paneKey) ?? false

  /** A snapshot of every linked conversation first, then its events; returns the release. */
  watch(host: ExternalConversationHost, listener: ConversationWatchListener): () => void {
    if (this.abort.signal.aborted) {
      throw new Error('connectors_disabled')
    }
    const events = (this.events ??= createSeamEvents(
      this.deps,
      this.chatDeliveries,
      this.abort.signal,
      host,
      this.audiences.any
    ))
    this.chatDeliveries.stopFollowing()
    return this.audiences.watch(host, listener, (heard) => events.watch(heard), this.deps.watched)
  }

  /** A turn end held for the owner's Slack posts, told now; false while nothing watches. */
  tellTurnEnd = (event: Parameters<ConversationEvents['tell']>[0]): boolean =>
    this.events?.tell(event) ?? false

  /** A bot's conversation is a native chat, which starts whether or not status hooks are on.
   *  `prepare` runs in the conversation's queue, just before the message goes to the chat. */
  async start(
    host: ExternalConversationHost,
    key: ConversationKey,
    deliveryId: string,
    input: ConnectorStartInput,
    prepare?: ReadyAsker
  ): Promise<ConversationStart> {
    const { agent, target, prompt, ...message } = input
    const opening = { ...message, text: prompt, deliveryId }
    const args = [agent, target, prompt]
    const initial = await this.deps.receipts.run(key, deliveryId, 'connector.start', args, () =>
      this.chain.deliver(conversationId(key), opening, prepare, async (delivered, signal) => {
        if (!isBotAgent(agent)) {
          return refused('unsupported_agent')
        }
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
    message: ConnectorMessage,
    prepare?: ReadyAsker
  ): Promise<Delivery> {
    const id = conversationId(key)
    return this.deps.receipts.run(key, deliveryId, 'connector.send', [message.text], () => {
      const queued = findLink(this.deps.store, key)
      if (queued) {
        this.linked.set(id, { key, worktreeId: queued.workspace.worktreeId })
      }
      return this.chain.deliver(id, { ...message, deliveryId }, prepare, async (ready, signal) => {
        const linked = findLink(this.deps.store, key)
        if (!linked) {
          throw new Error('external_conversation_not_found')
        }
        const delivered = await this.deliver(host, key, linked, ready, signal)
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

  /** Attaches a freshly written link to live watches, adopting any in-flight native turn. */
  attachExistingLink(
    workspace: LinkedConversation['workspace'],
    link: ExternalConversationLink,
    options?: { adoptInFlightTurn?: boolean }
  ): void {
    const ctx = {
      signal: this.abort.signal,
      deps: this.deps,
      chatDeliveries: this.chatDeliveries,
      linked: this.linked,
      events: this.events
    }
    attachExistingSeamLink(ctx, workspace, link, options)
  }

  /** Links a conversation to an existing native chat, which runs only on this host. */
  linkChat(key: ConversationKey, chat: LinkableChat, text?: string, asker?: ConnectorAsker): void {
    linkSeamChat(
      { signal: this.abort.signal, deps: this.deps, events: this.events },
      key,
      chat,
      text,
      asker
    )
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
    this.deps.onUnlinked?.(unlinkedOf(dropped.link, dropped.link.bot))
    this.deps.onLinked?.()
  }

  private deliverToChat(
    host: ExternalConversationHost,
    key: ConversationKey,
    chat: LinkableChat,
    message: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal
  ): Promise<Delivery> {
    return deliverSeamToChat(
      { deps: this.deps, chatDeliveries: this.chatDeliveries, linked: this.linked },
      host,
      key,
      chat,
      message,
      signal
    )
  }

  private deliver(
    host: ExternalConversationHost,
    key: ConversationKey,
    linked: LinkedConversation,
    message: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal
  ): Promise<Delivery> {
    return deliverSeamLinked(
      { deps: this.deps, chatDeliveries: this.chatDeliveries, linked: this.linked },
      host,
      key,
      linked,
      message,
      signal
    )
  }
}
