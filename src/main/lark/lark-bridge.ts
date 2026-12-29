import type { LarkOwnerDmRoute } from './lark-owner-dm-route'
import { withLarkOutboundGuard } from './lark-outbound-guard'
// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { dispatchLarkActivityPatch } from './lark-activity-patch'
import {
  addLarkPickupReaction,
  notifyLarkDispatchFailed,
  replyLarkNote
} from './lark-bridge-delivery'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { LarkConversationTurns, type LarkRun } from './lark-conversation-turns'
import { isLarkQuotaExceededError } from './lark-http-transport'
import { isLarkSendPermissionError } from './lark-send-permission'
import { prepareLarkDispatchInput } from './lark-quoted-message'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { sendLarkFiles } from './lark-outbound-files'
import { asLarkAsker, noteLarkRequest, noteLarkTurn } from './lark-own-answers'
import { answerLarkPrompt, handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRoutedMessage, LarkRouterDeps } from './lark-router'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { cancelLarkConversation } from './lark-status-card-updater'
import { closeLarkCards, settleLarkTurnEnd } from './lark-turn-end'
import type { LarkInboundMessageEvent } from './lark-ws-events'
import { readLarkOwnerDmContainer } from './lark-owner-dm-key'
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

  drainReplies = (onlyAppId?: string): Promise<void> =>
    withLarkOutboundGuard(
      () => true,
      () => this.drainer.drain(onlyAppId)
    )

  sendFiles = async (externalId: string, replyId: string, files: readonly OutboundFileItem[]) => {
    if (this.deps.conversationAllowed?.(externalId) === false) {
      return { sent: 0, failed: 'pairing_revoked' as const }
    }
    return withLarkOutboundGuard(
      () => this.outboundAllowed(externalId),
      () =>
        sendLarkFiles({
          ...this.deps,
          replyInThreadDisabled: this.replyInThreadDisabled,
          drainReplies: (id) => this.drainReplies(id),
          externalId,
          replyId,
          files
        })
    )
  }

  asAsker = (event: LarkInboundMessageEvent): Promise<LarkInboundMessageEvent> =>
    asLarkAsker(event, this.deps.getClient(event.appId))

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound = (routed: LarkRoutedMessage): Promise<void> =>
    this.dispatch(routed).catch((error: unknown) => this.failed(routed, error))

  answeredByTyping = (routed: LarkRoutedMessage): Promise<boolean> =>
    answerLarkByTyping({
      routed,
      client: this.deps.getClient(routed.app.appId),
      seam: this.deps.seam(),
      host: this.deps.host(),
      router: this.deps.getRouter(),
      resolveOwnerDm: this.deps.resolveOwnerDm
    }).catch(async (error: unknown) => {
      if (error instanceof Error && error.message.startsWith('owner_dm_')) {
        await this.ownerDmUnavailable(routed)
        return true
      }
      return this.failed(routed, error)
    })

  private async failed(routed: LarkRoutedMessage, error: unknown): Promise<never> {
    const { appId } = routed.app
    if (isLarkSendPermissionError(error)) {
      this.deps.onSendOutcome?.(appId, 'missing_permission')
    } else {
      await notifyLarkDispatchFailed(this.deps.getClient(appId), routed.event.messageId)
    }
    await this.ackReactions.clear(appId, [routed.event.messageId])
    throw error
  }

  private ownerDmUnavailable(routed: LarkRoutedMessage): Promise<void> {
    return replyLarkNote(
      this.deps.getClient(routed.app.appId),
      routed.event.messageId,
      routed.app.region === 'feishu'
        ? '主人私聊的会话选择已更改或目标不可用。此消息未发送到其他会话。目标可能正在处理桌面回合；待其结束后重发，或在 Orca 的 Bot 连接设置中重新选择会话或切回独立会话。'
        : 'The owner DM selection changed or its chat is unavailable. This message was not sent to another chat. It may be busy with a desktop turn; wait for it to finish and resend, or choose a chat or Independent in the bot’s Orca connection settings.'
    )
  }

  private async dispatch(routed: LarkRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.app.appId)
    if (!seam || !client) {
      return
    }
    let ownerDm: LarkOwnerDmRoute | null | undefined
    try {
      ownerDm = this.deps.resolveOwnerDm?.(routed)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('owner_dm_')) {
        await this.ownerDmUnavailable(routed)
        return
      }
      throw error
    }
    const prepared = await prepareLarkDispatchInput({
      ...this.deps,
      client,
      routed,
      ensureChat: () => this.deps.host().chat?.ensure()
    })
    if (!prepared) {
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
        stateStore: this.deps.stateStore,
        replyInThreadDisabled: this.replyInThreadDisabled,
        now: this.now()
      })
    const externalId = ownerDm?.target?.externalId ?? larkConversationExternalId(appId, containerId)
    this.ackReactions.setConversation(appId, messageId, externalId)
    // Taking a card back leaves a line in a group, so people talking to each other get none.
    const mentioned = !routed.isGroup || routed.mentionedBot === true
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
    const card = mentioned ? await openTurn() : undefined
    const turn = card?.deliveryIds.includes(messageId) ? card : undefined
    if (turn) {
      this.admitting.add(turn)
    }
    const refused = async () => turn && this.turns.refused(turn, messageId)
    const { delivery, markAccepted } = await deliverLarkTopicTurn({
      ...this.deps,
      client,
      host: this.deps.host(),
      seam,
      containerId,
      externalId,
      routed,
      ...(ownerDm ? { ownerDm } : {}),
      ...prepared,
      existingThread,
      timeoutMs: this.deps.topicHistoryTimeoutMs,
      now: this.now
    })
      .finally(() => {
        if (turn) {
          this.admitting.delete(turn)
        }
      })
      .catch(async (error: unknown) => {
        await refused()
        throw error
      })
    if (delivery.outcome === 'accepted') {
      markAccepted()
      noteLarkRequest(externalId, messageId)
      if (card && !turn) {
        void ((await this.turns.joined(card, messageId)) || (await openTurn()))
      } else if (turn && delivery.inTurn) {
        await this.turns.releaseInTurn(turn)
      }
      return
    }
    await refused()
    await this.ackReactions.clear(appId, [messageId])
    if (ownerDm && delivery.outcome === 'refused') {
      await this.ownerDmUnavailable(routed)
    }
  }

  answerPrompt: NonNullable<LarkRouterDeps['onPromptAnswer']> = (prompt, optionId, actor, meta) =>
    answerLarkPrompt({
      ...this.deps,
      ...meta,
      seam: this.deps.seam(),
      client: this.deps.getClient(prompt.appId),
      router: this.deps.getRouter(),
      prompt,
      optionId,
      actorOpenId: actor,
      canUpdateCard: this.deps.captureCardUpdatePermission?.(
        prompt.appId,
        actor,
        prompt.isGroup === true,
        meta?.role === 'owner'
      )
    })

  cancelConversation(
    appId: string,
    extId: string,
    msgId?: string,
    turnId?: number,
    validate?: () => boolean
  ) {
    return cancelLarkConversation(
      this.deps,
      this.turnUi,
      appId,
      extId,
      this.now(),
      msgId,
      turnId,
      validate
    )
  }

  private outboundAllowed(externalId: string): boolean {
    const appId = parseLarkConversationExternalId(externalId)?.appId ?? ''
    return (
      this.deps.connectionCurrent?.(appId) !== false &&
      this.deps.conversationAllowed?.(externalId) !== false
    )
  }

  private handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    return withLarkOutboundGuard(
      () => event.kind === 'snapshot' || this.outboundAllowed(event.conversation.externalId),
      () => this.applySeamEvent(event)
    )
  }

  private async applySeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot') {
      for (const { conversation, turnId, answers } of event.conversations) {
        if (this.deps.conversationAllowed?.(conversation.externalId) === false) {
          continue
        }
        const { source, externalId: id } = conversation
        void (
          source === 'lark' &&
          withLarkOutboundGuard(
            () => this.outboundAllowed(id),
            () => this.turns.run(id, (r) => this.turns.resume(r, turnId, answers))
          )
        )
      }
      return
    }
    const { source, externalId } = event.conversation
    if (this.deps.conversationAllowed?.(externalId) === false) {
      return
    }
    const parsed = source === 'lark' ? parseLarkConversationExternalId(externalId) : null
    if (!parsed) {
      return
    }
    if (
      readLarkOwnerDmContainer(parsed.containerId) &&
      ((event.kind === 'prompt' && event.prompt.raisedBy === 'orca') ||
        ((event.kind === 'turn-started' || event.kind === 'turn-ended') && event.adopted))
    ) {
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
    if (event.kind === 'turn-started' && !event.adopted) {
      const requests = event.answers ?? (event.deliveryId ? [event.deliveryId] : [])
      this.turns.started(run, event.at, requests)
      noteLarkTurn(externalId, event.at, requests)
    } else if (event.kind === 'prompt' && !event.answered && !event.closed) {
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
}
