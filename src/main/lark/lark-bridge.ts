// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import { connectorRefusalSentence } from '#shared/connectors/connector-failure-copy'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { BotItemChatCard } from '../bots/items/bot-item-local-cards'
import { directCommandOf } from '../external-conversations/external-conversation-direct-command'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { dispatchLarkActivityPatch } from './lark-activity-patch'
import {
  addLarkPickupReaction,
  buildConnectorAsker,
  notifyLarkDispatchFailed,
  replyLarkNote,
  resolveLarkDeliveryTarget
} from './lark-bridge-delivery'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { LarkConversationTurns, type LarkRun } from './lark-conversation-turns'
import { isLarkQuotaExceededError } from './lark-http-transport'
import { isLarkSendPermissionError } from './lark-send-permission'
import { prepareLarkDispatchInput } from './lark-quoted-message'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { sendLarkFiles } from './lark-outbound-files'
import { asLarkAsker } from './lark-own-answers'
import {
  answerLarkPrompt,
  handleLarkPromptSeamEvent,
  putLarkItemCard
} from './lark-prompt-delivery'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouterDeps } from './lark-router'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { cancelLarkConversation } from './lark-status-card-updater'
import { closeLarkCards, settleLarkTurnEnd } from './lark-turn-end'
import {
  larkClientForInstallation,
  larkGuardedDisabledChats,
  larkGuardedStateStore,
  larkLiveDispatchClient
} from './lark-role-now'
import type { LarkInboundMessageEvent } from './lark-ws-events'
import {
  bindStatusCardDrainerCallbacks,
  createLarkTurnUi,
  openLarkMessageTurn,
  type LarkTurnSlot,
  type LarkTurnUi
} from './lark-status-cards'
import {
  clearLarkTopicState,
  deliverLarkTopicTurn,
  openOrReuseLarkContainer
} from './lark-topic-turn'
import { answerLarkByTyping } from './lark-typed-answer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turnUi: LarkTurnUi
  private readonly turns: LarkConversationTurns
  private readonly admitting = new WeakSet<LarkTurnSlot>()
  readonly replyInThreadDisabled = new Set<string>()
  private readonly ackReactions: ConnectorAckReactions<string>
  private readonly drainer: LarkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: LarkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.patchThrottleMs = deps.patchThrottleMs ?? DEFAULT_PATCH_THROTTLE_MS
    this.turnUi = createLarkTurnUi({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      replyInThreadDisabled: this.replyInThreadDisabled,
      now: this.now,
      patchThrottleMs: this.patchThrottleMs
    })
    this.turns = new LarkConversationTurns({
      ...deps,
      turnUi: this.turnUi,
      drain: (appId) => void this.drainReplies(appId)
    })
    this.ackReactions = new ConnectorAckReactions<string>(async (appId, messageId, reactionId) => {
      await deps.getClient(appId)?.deleteReaction(messageId, reactionId)
    }, '[lark-bridge]')
    this.drainer = new LarkReplyDrainer({
      ...deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      ...bindStatusCardDrainerCallbacks(this.turnUi, deps.stateStore),
      isBusy: this.turns.busy,
      awaitsEnd: this.turns.awaitsEnd,
      work: this.turns.work,
      clearAckReactions: (appId, messageIds) => this.ackReactions.clear(appId, messageIds),
      onQuotaResume: () => void (this.unwatch && this.startWatching(true)),
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  /** `replay`: an app just connected, so watch afresh (before releasing the old watch): its new
   *  snapshot replays prompts pending for that app, which had no client before. */
  startWatching(replay = false): void {
    const seam = this.unwatch && !replay ? null : this.deps.seam()
    if (seam) {
      this.unwatch = rewatchLocal(seam, this.deps.host(), this.unwatch, (event) => {
        void this.handleSeamEvent(event).catch((err: unknown) => {
          if (isLarkQuotaExceededError(err) && event.kind !== 'snapshot') {
            void this.drainReplies(
              parseLarkConversationExternalId(event.conversation.externalId)?.appId
            )
          } else {
            console.warn('[lark-bridge] seam event error', err)
          }
        })
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.turnUi.clearAccount()
    this.turns.clear()
    clearLarkTopicState()
    this.deps.getRouter().promptCards.clear()
    this.ackReactions.forget()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    this.turnUi.clearAccount(appId)
    this.turns.clear(appId)
    const prefix = `${appId}:`
    ;[...this.replyInThreadDisabled].forEach(
      (k) => k.startsWith(prefix) && this.replyInThreadDisabled.delete(k)
    )
    clearLarkTopicState(appId)
    this.ackReactions.forget(appId)
    this.drainer.clearApp(appId)
  }

  drainReplies = (onlyAppId?: string): Promise<void> => this.drainer.drain(onlyAppId)

  sendFiles = (externalId: string, replyId: string, files: readonly OutboundFileItem[]) =>
    sendLarkFiles({
      ...this.deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      drainReplies: (id) => this.drainReplies(id),
      externalId,
      replyId,
      files
    })

  asAsker = (event: LarkInboundMessageEvent): Promise<LarkInboundMessageEvent> =>
    asLarkAsker(event, this.deps.getClient(event.appId))

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound = (routed: LarkRoutedMessage): Promise<void> =>
    this.dispatch(routed).catch((error: unknown) => this.failed(routed, error))

  answeredByTyping = (routed: LarkRoutedMessage): Promise<boolean> => {
    const client = larkClientForInstallation(this.deps, routed.app)
    if (!client) {
      return Promise.resolve(false)
    }
    return answerLarkByTyping({
      routed,
      client,
      seam: this.deps.seam(),
      host: this.deps.host(),
      router: this.deps.getRouter(),
      onAnswered: this.onAnswered
    }).catch((error: unknown) => this.failed(routed, error))
  }

  private onAnswered = ({ externalId, promptId }: LarkPendingPrompt): void =>
    this.turns.quiet.answered(externalId, promptId)

  private async failed(routed: LarkRoutedMessage, error: unknown): Promise<never> {
    const client = larkClientForInstallation(this.deps, routed.app)
    if (client) {
      const { appId } = routed.app
      if (isLarkSendPermissionError(error)) {
        this.deps.onSendOutcome?.(appId, 'missing_permission')
      } else {
        await notifyLarkDispatchFailed(client, routed.event.messageId)
      }
      await this.ackReactions.clear(appId, [routed.event.messageId])
    }
    throw error
  }

  private async dispatch(routed: LarkRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const liveClient = () => larkLiveDispatchClient(this.deps, this.deps.getRouter(), routed)
    const initialClient = liveClient()
    if (!seam || !initialClient) {
      return
    }
    const prepared = await prepareLarkDispatchInput({
      ...this.deps,
      client: initialClient,
      routed,
      ensureChat: () => this.deps.host().chat?.ensure()
    })
    const client = prepared ? liveClient() : null
    if (!prepared || !client) {
      return
    }
    const { appId } = routed.app
    const { messageId } = routed.event
    this.startWatching()
    this.ackReactions.track(appId, messageId, addLarkPickupReaction(client, appId, messageId))

    const { containerId, statusMessageId, replyToMessageId, existingThread } =
      await openOrReuseLarkContainer({
        client,
        routed,
        stateStore: larkGuardedStateStore(this.deps.stateStore, () => liveClient() !== null),
        replyInThreadDisabled: larkGuardedDisabledChats(
          this.replyInThreadDisabled,
          () => liveClient() !== null
        ),
        now: this.now()
      })
    if (!liveClient()) {
      if (statusMessageId) {
        void client.deleteMessage(statusMessageId).catch(() => undefined)
      }
      if (larkClientForInstallation(this.deps, routed.app)) {
        await this.ackReactions.clear(appId, [messageId])
      }
      return
    }
    if (statusMessageId && routed.regexTriggered && !routed.mentionedBot) {
      await this.dispatchPreopenedRegexTurn({
        seam,
        liveClient,
        routed,
        prepared,
        containerId,
        statusMessageId,
        replyToMessageId,
        existingThread
      })
      return
    }
    const externalId = larkConversationExternalId(appId, containerId)
    this.ackReactions.setConversation(appId, messageId, externalId)
    // Taking a card back leaves a line in a group, so only a mention outside the stream gets one now.
    const mentioned = !routed.isGroup || Boolean(routed.event.threadId && routed.mentionedBot)
    // Decided in the queue: a step before it may be posting the card it joins.
    const openTurn = () =>
      this.turns.run(
        externalId,
        async () =>
          (statusMessageId ? undefined : this.turns.joinable(externalId)) ??
          openLarkMessageTurn(
            this.turnUi,
            this.deps.stateStore,
            client,
            routed,
            externalId,
            statusMessageId,
            replyToMessageId
          )
      )
    // Orca answers `!new` itself: no turn, so no card.
    const command = directCommandOf(
      { source: 'lark', externalId },
      {
        asker: buildConnectorAsker({ ...routed, text: prepared.text }),
        reply: { account: appId },
        images: prepared.images
      }
    )
    const card = mentioned && command !== 'new' ? await openTurn() : undefined
    const turn = card?.deliveryIds.includes(messageId) ? card : undefined
    if (turn) {
      this.admitting.add(turn)
    }
    const refused = async () => turn && this.turns.refused(turn, messageId)
    const delivering = deliverLarkTopicTurn({
      ...this.deps,
      client,
      host: this.deps.host(),
      seam,
      containerId,
      externalId,
      routed,
      ...prepared,
      existingThread,
      timeoutMs: this.deps.topicHistoryTimeoutMs,
      now: this.now
    })
    const { delivery, markAccepted } = await this.turns
      .whileStarting(externalId, messageId, delivering)
      .finally(() => {
        if (turn) {
          this.admitting.delete(turn)
        }
      })
      .catch(async (error: unknown) => {
        await refused()
        throw error
      })
    if (delivery.outcome === 'accepted' && !delivery.answered) {
      markAccepted()
      this.turns.quiet.arm(externalId, mentioned ? [] : [messageId])
      if (card && !turn) {
        void ((await this.turns.joined(card, messageId)) || (await openTurn()))
      } else if (turn && delivery.inTurn) {
        await this.turns.releaseInTurn(turn)
      }
      return
    }
    await refused()
    await this.ackReactions.clear(appId, [messageId])
    // Said to a person who asked it; an answer to another app could start a loop.
    const addressed = !routed.isGroup || routed.mentionedBot || routed.quotedBot
    const asked = addressed && routed.event.senderType === 'user' && !routed.via
    const sentence =
      asked &&
      delivery.outcome === 'refused' &&
      connectorRefusalSentence(delivery, process.platform)
    if (sentence && this.deps.getClient(appId) === client) {
      await replyLarkNote(client, messageId, sentence, `refused:${messageId}`)
    }
  }

  async putItemCard(externalId: string, card: BotItemChatCard, ref?: string) {
    const { stateStore, getBotNameForApp } = this.deps
    const appId = parseLarkConversationExternalId(externalId)?.appId ?? ''
    const client = this.deps.getClient(appId)
    const target = resolveLarkDeliveryTarget(stateStore, getBotNameForApp, appId, externalId)
    return client && target
      ? putLarkItemCard(client, target, externalId, card, ref, this.replyInThreadDisabled)
      : null
  }

  answerPrompt: NonNullable<LarkRouterDeps['onPromptAnswer']> = (prompt, optionId, actor, meta) =>
    answerLarkPrompt({
      ...this.deps,
      ...meta,
      seam: this.deps.seam(),
      client: this.deps.getClient(prompt.appId),
      router: this.deps.getRouter(),
      onAnswered: this.onAnswered,
      prompt,
      optionId,
      actorOpenId: actor
    })

  /** By its button, or without `msgId` by its word, which stops only what is still open. */
  cancelConversation: NonNullable<LarkRouterDeps['onStopRequested']> = async (
    appId,
    extId,
    msgId,
    turnId,
    request
  ) =>
    (msgId !== undefined || (await this.turns.hasOpen(extId, request))) &&
    cancelLarkConversation(this.deps, this.turnUi, appId, extId, this.now(), msgId, turnId)

  private async handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot') {
      for (const { conversation, turnId, answers } of event.conversations) {
        const { source, externalId: id } = conversation
        void (source === 'lark' && this.turns.run(id, (r) => this.turns.resume(r, turnId, answers)))
      }
      return
    }
    const { source, externalId } = event.conversation
    const parsed = source === 'lark' ? parseLarkConversationExternalId(externalId) : null
    if (!parsed) {
      return
    }
    const { appId } = parsed
    // A deleted chat can unlink while the new message already has its own Working card.
    const card = event.kind === 'unlinked' ? this.turns.joinable(externalId) : undefined
    const keep = card && this.admitting.has(card) ? card : undefined
    const apply = (run: LarkRun) => this.applyInOrder(appId, event, run, keep)
    if (event.kind !== 'turn-ended') {
      await this.turns.run(externalId, apply)
      return
    }
    const { turns, ackReactions, drainer } = this
    const deps = { ...this.deps, turns, ackReactions, drainer }
    await settleLarkTurnEnd(deps, appId, event, this.now(), apply)
  }

  private async applyInOrder(
    appId: string,
    event: ConversationEvent,
    run: LarkRun,
    keep?: LarkTurnSlot
  ): Promise<void> {
    const { externalId } = event.conversation
    this.turns.note(run, event)
    if (event.kind === 'prompt' && !event.answered && !event.closed) {
      await this.turns.show(run, event)
    }
    const client = this.deps.getClient(appId)
    if (
      client &&
      (await handleLarkPromptSeamEvent({
        ...this.deps,
        client,
        router: this.deps.getRouter(),
        replyInThreadDisabled: this.replyInThreadDisabled,
        appId,
        activeTarget: this.turnUi.turns.get(externalId)?.[0]?.meta,
        event
      }))
    ) {
      return
    }
    if (event.kind === 'unlinked') {
      this.turns.unlinked(run, keep)
      if (keep) {
        return
      }
      await closeLarkCards(this.deps, appId, externalId, 'stopped')
      await this.ackReactions.clearConversation(appId, externalId)
    } else if (event.kind === 'activity') {
      const { stateStore } = this.deps
      const slot = await this.turns.show(run, event)
      if (!slot) {
        return
      }
      // Not awaited: an update waits only for the one before it, and holds nothing else up.
      void dispatchLarkActivityPatch({
        ...this.deps,
        turns: this.turnUi.turns,
        externalId,
        slot,
        event,
        now: this.now,
        patchThrottleMs: this.patchThrottleMs,
        isWatching: () => this.unwatch !== null,
        patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, stateStore, id, msgId, card)
      })
    }
  }

  private async dispatchPreopenedRegexTurn(input: {
    seam: NonNullable<ReturnType<LarkBridgeDeps['seam']>>
    liveClient: () => ReturnType<LarkBridgeDeps['getClient']>
    routed: LarkRoutedMessage
    prepared: NonNullable<Awaited<ReturnType<typeof prepareLarkDispatchInput>>>
    containerId: string
    statusMessageId: string
    replyToMessageId?: string
    existingThread: Awaited<ReturnType<typeof openOrReuseLarkContainer>>['existingThread']
  }): Promise<void> {
    const {
      seam,
      liveClient,
      routed,
      prepared,
      containerId,
      statusMessageId,
      replyToMessageId,
      existingThread
    } = input
    const { appId } = routed.app
    const { messageId } = routed.event
    const externalId = larkConversationExternalId(appId, containerId)
    this.ackReactions.setConversation(appId, messageId, externalId)
    const card = await this.turns.run(externalId, async () => {
      const currentClient = liveClient()
      return currentClient
        ? openLarkMessageTurn(
            this.turnUi,
            this.deps.stateStore,
            currentClient,
            routed,
            externalId,
            statusMessageId,
            replyToMessageId
          )
        : undefined
    })
    const turn = card?.deliveryIds.includes(messageId) ? card : undefined
    const refused = async () => turn && this.turns.refused(turn, messageId)
    const deliverClient = card ? liveClient() : null
    if (!deliverClient) {
      const ownerClient = larkClientForInstallation(this.deps, routed.app)
      if (turn) {
        await refused()
      } else if (ownerClient) {
        void ownerClient.deleteMessage(statusMessageId).catch(() => undefined)
      }
      if (ownerClient) {
        await this.ackReactions.clear(appId, [messageId])
      }
      return
    }
    const { delivery, markAccepted } = await deliverLarkTopicTurn({
      ...this.deps,
      client: deliverClient,
      host: this.deps.host(),
      seam,
      containerId,
      externalId,
      routed,
      ...prepared,
      existingThread,
      timeoutMs: this.deps.topicHistoryTimeoutMs,
      now: this.now
    }).catch(async (error: unknown) => {
      await refused()
      throw error
    })
    if (delivery.outcome === 'accepted') {
      markAccepted()
      if (turn && delivery.inTurn) {
        await this.turns.releaseInTurn(turn)
      }
      return
    }
    await refused()
    await this.ackReactions.clear(appId, [messageId])
  }
}
