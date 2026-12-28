import type {
  ConnectorAsker,
  ConnectorAnswer
} from '../../shared/connectors/connector-cloud-contract'
import { slackChannelPlaceOf, type SlackPlace } from '../../shared/connectors/slack-place'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { nameLinkedPlace } from './external-conversation-place'
import { isBotAgent } from '../../shared/bot-types'
import * as chatHost from './external-conversation-chat'
import { answerConversation, type AnswerMeta } from './external-conversation-answer'
import * as aq from './external-conversation-async-questions'
import {
  bindingModeForStart,
  deliverBotSideChatWithReopen,
  withEarlyClosedTabBaseline,
  type DeliveryBindingMode,
  type EarlyClosedTabBaseline
} from './bot-closed-tab-reopen'
import { botChatFor } from './external-conversation-bots'
import {
  ChatDeliveries,
  linkedChat,
  type LinkableChat
} from './external-conversation-chat-delivery'
import { cancelConversation } from './external-conversation-cancel'
import { resumeRefusal } from './external-conversation-resume'
import {
  ConversationChain,
  type ConversationChainPin,
  type QueuedWork,
  type ReadyAsker
} from './external-conversation-chain'
import { GoneChats, unlinkedByRelink, unlinkedOf } from './external-conversation-gone-chats'
import type { ConversationEvents, ConversationWatchListener } from './external-conversation-events'
import { WatchAudiences } from './external-conversation-watch-audiences'
import { conversationOwnsTurn, leadOf, TurnEndSettler } from './external-conversation-turn-state'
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
import {
  claimLinks,
  labelLink,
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
import { createSeamEvents, followUnwatchedSeam } from './external-conversation-seam-events'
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
  private readonly unwatchedSettling = new TurnEndSettler()
  /** Built by the first watcher, so an unwatched seam subscribes to nothing. */
  private events: ConversationEvents | null = null
  private readonly audiences = new WatchAudiences(
    () => this.deps.promptsAudience?.() === true,
    (key) => findLink(this.deps.store, key)?.link.account
  )
  private readonly releaseRemovals: () => void
  /** Links whose chat was deleted: dropped, and the cloud told the thread is free. */
  readonly goneChats: GoneChats

  private readonly trackUnwatched = (paneKey: string, work: Promise<unknown>): void => {
    this.unwatchedSettling.begin(paneKey, () => {}).track(work)
  }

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
      followUnwatchedSeam(
        deps,
        this.chatDeliveries,
        deps.unwatchedChatHost,
        this.abort.signal,
        this.trackUnwatched
      )
    }
  }

  dispose(reason: 'connectors_disabled'): void {
    this.releaseRemovals()
    this.events?.reset()
    this.chatDeliveries.clear()
    this.chatDeliveries.stopFollowing()
    this.unwatchedSettling.clear()
    this.abort.abort(reason)
  }

  /** Signed out or switched account: the last account's cloud hears nothing more. Its chats keep it on
   *  their link, so the next account's cloud never hears of them; Telegram, Feishu/Lark and iMessage go on. */
  resetAccount(): void {
    this.audiences.dropCloud()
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
    return this.deps.receipts.run(key, id, 'connector.cancel', args, () =>
      this.chain.trackActivity(
        conversationId(key),
        turnIsCurrent()
          ? cancelConversation(host, seam, key, this.abort.signal, turnIsCurrent)
          : Promise.resolve(refused('turn_not_running'))
      )
    )
  }

  /** Whether the chat's running turn is its conversation's, so workers it starts report there too: a
   *  turn the owner typed that the Slack mirror posted to the thread is the thread's ask as well. */
  conversationTurn(chats: chatHost.ConversationChatHost | undefined, sessionId: string): boolean {
    const linked = findLinkForSession(this.deps.store, sessionId)
    return Boolean(
      linked &&
      (conversationOwnsTurn(linked.link, this.turnFacts(chats)) ||
        this.deps.slackMirror?.()?.turnPosted(sessionId))
    )
  }

  /** The single connector delivery the chat's running turn answers, if any. */
  turnAnswerDeliveryId = (chats: chatHost.ConversationChatHost | undefined, sessionId: string) =>
    chatHost.runningTurnAnswerDeliveryId(chats, sessionId, this.linkForSession(sessionId))
  linkForSession = (sessionId: string) => findLinkForSession(this.deps.store, sessionId)?.link
  private turnFacts = (chats: chatHost.ConversationChatHost | undefined) =>
    chatHost.chatTurnFacts(chats, this.deps.store, (id) => this.chatDeliveries.pending(id))
  replyTarget = (paneKey: string): ReturnType<ConversationEvents['replyTarget']> =>
    this.events?.replyTarget(paneKey) ?? null
  turnBusy = (paneKey: string): boolean => this.events?.turnBusy(paneKey) ?? false

  /** Pins an exact activity counter for `key` during a close check without bounded eviction. */
  pinCloseActivity = (key: ConversationKey): ConversationChainPin =>
    this.chain.pinActivity(conversationId(key))

  /** Read-only snapshot of scoped seam activity and generation tokens for close admission. */
  captureCloseSnapshot(
    key: ConversationKey,
    sessionId: string,
    paneKey: string,
    chats?: chatHost.ConversationChatHost
  ): {
    ready: boolean
    idle: boolean
    deliveryGeneration: object | undefined
    deliveryClearCount: number
  } {
    const id = conversationId(key)
    const ready = !this.abort.signal.aborted
    const row = this.deps.readHookRow(paneKey)
    const hookBusy = Boolean(row && (row.state !== 'done' || leadOf(row).state !== 'done'))
    const idle =
      ready &&
      !this.chain.hasPending(id) &&
      !this.chatDeliveries.hasActivity(sessionId) &&
      !this.unwatchedSettling.has(paneKey) &&
      !this.turnBusy(paneKey) &&
      this.replyTarget(paneKey)?.turnId == null &&
      !(this.events?.hasPendingActivity(paneKey, key) ?? false) &&
      !this.conversationTurn(chats ?? this.deps.unwatchedChatHost, sessionId) &&
      !hookBusy &&
      !(this.deps.hasPendingReplyOutbox?.({ sessionId, conversation: key }) ?? false)
    return {
      ready,
      idle,
      deliveryGeneration: this.chatDeliveries.generationOf(sessionId),
      deliveryClearCount: this.chatDeliveries.clearCount
    }
  }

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
      this.audiences.any,
      this.trackUnwatched
    ))
    this.chatDeliveries.stopFollowing()
    if (host.account) {
      claimLinks(this.deps.store, host.account)
    }
    return this.audiences.watch(host, listener, (heard) => events.watch(heard), this.deps.watched)
  }

  /** A turn end held for the owner's Slack posts, told now; false while no watch takes it. */
  tellTurnEnd = (event: Parameters<ConversationEvents['tell']>[0]): boolean =>
    this.audiences.takes(event.conversation) && (this.events?.tell(event) ?? false)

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
      withEarlyClosedTabBaseline(
        { store: this.deps.store, bots: host.bots, chatHost: host.chat, key },
        (earlyBaseline) =>
          this.chain.deliver(conversationId(key), opening, prepare, async (delivered, signal) => {
            if (!isBotAgent(agent)) {
              return refused('unsupported_agent')
            }
            const existing = findLink(this.deps.store, key)
            const chat = await botChatFor(
              this.deps.store,
              host.bots,
              key,
              target,
              delivered,
              signal
            )
            if ('outcome' in chat) {
              return chat
            }
            return this.deliverToChat(
              host,
              key,
              chat,
              delivered,
              signal,
              bindingModeForStart(existing, chat),
              earlyBaseline
            )
          })
      )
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
      return withEarlyClosedTabBaseline(
        { store: this.deps.store, bots: host.bots, chatHost: host.chat, key },
        (baseline) =>
          this.chain.deliver(id, { ...message, deliveryId }, prepare, async (ready, signal) => {
            const linked = findLink(this.deps.store, key)
            if (!linked) {
              throw new Error('external_conversation_not_found')
            }
            return this.goneChats.settle(
              key,
              await this.deliver(host, key, linked, ready, signal, baseline)
            )
          })
      )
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
    const dropped = unlinkedByRelink(this.deps.store, key, chat)
    const written = writeChatLink(this.deps.store, key, chat, text)
    dropped.forEach((d) => this.deps.onUnlinked?.(d))
    const linked = (asker && this.deps.slackMirror?.()?.opened(written, asker, fresh)) || written
    const kept = !linked ? findLink(this.deps.store, key) : null
    if (linked) {
      this.events?.linked(linked, this.deps.actsForOf?.(chat.sessionId))
      this.deps.onLinked?.()
    } else if (kept) {
      // One an automation began, or an older Orca, may learn only now that it is in a Teams channel.
      const known = (asker && this.deps.slackMirror?.()?.opened(kept, asker, false)) || kept
      this.events?.delivered(known.link)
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
    this.deps.onUnlinked?.(unlinkedOf(dropped.link, dropped.link.bot))
    this.deps.onLinked?.()
  }

  private async deliverToChat(
    host: ExternalConversationHost,
    key: ConversationKey,
    chat: LinkableChat,
    message: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal,
    binding: DeliveryBindingMode,
    earlyBaseline?: EarlyClosedTabBaseline | null
  ): Promise<Delivery> {
    this.linked.set(conversationId(key), { key, worktreeId: chat.worktreeId })
    const { store, askerImages } = this.deps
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
          chatHost.sessionProviderOf(live, chat.sessionId)
        ),
      dispatch: async (live, images, bindingValid) => {
        const latest = findLink(store, key)
        if (account && latest && latest.link.account !== account && bindingValid()) {
          labelLink(store, latest, account)
        }
        const delivered = await this.chatDeliveries.deliver(
          live,
          key,
          { ...chat, account },
          { ...message, signal, bindingValid, ...(images.length > 0 ? { images } : {}) }
        )
        if (message.reply) {
          this.deps.replyAdmitted?.(chat.sessionId)
        }
        if (delivered.outcome !== 'refused' && bindingValid()) {
          recordLastTurn(this.deps, key, 'conversation', {
            worktreeId: chat.worktreeId,
            sshHostId: null
          })
        }
        return delivered
      }
    })
  }

  private async deliver(
    host: ExternalConversationHost,
    key: ConversationKey,
    { workspace, link }: LinkedConversation,
    message: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal,
    earlyBaseline?: EarlyClosedTabBaseline | null
  ): Promise<Delivery> {
    const chat = link.bot
      ? await botChatFor(this.deps.store, host.bots, key, link.bot, message, signal)
      : linkedChat(workspace.worktreeId, link)
    if ('outcome' in chat) {
      return chat
    }
    const refusal = await resumeRefusal(message, host.chat, chat.sessionId, { workspace, link })
    return (
      refusal ??
      this.deliverToChat(host, key, chat, message, signal, { kind: 'existing' }, earlyBaseline)
    )
  }
}
