import type { LarkBridgeDeps } from './lark-host-service-types'
import { bindStatusCardDrainerCallbacks } from './lark-status-card-claims'
// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { clearTrailingPatchTimer, dispatchLarkActivityPatch } from './lark-activity-patch'
import { MAX_ACTIVE_SINGLE_CARDS, needsSingleCardSlot } from './lark-state-codec'
import { notifyLarkDispatchFailed, shouldUseSingleCard } from './lark-bridge-delivery'
import { isLarkQuotaExceededError } from './lark-http-transport'
import { isLarkSendPermissionError } from './lark-send-permission'
import { asLarkAsker, noteLarkTurn } from './lark-own-answers'
import type { LarkInboundMessageEvent } from './lark-ws-events'
import { dispatchLarkInbound } from './lark-dispatch-inbound'
import { parseLarkConversationExternalId } from './lark-message-text'
import { blocksLarkFiles, sendLarkFiles } from './lark-outbound-files'
import { answerLarkPrompt, handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkPendingPrompt, LarkRoutedMessage } from './lark-router'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { cancelLarkConversation, settleLarkTurnEnd } from './lark-status-card-updater'
import { createLarkTurnUi, type LarkTurnUi } from './lark-status-cards'
import { clearLarkTopicState, runSerializedByKey } from './lark-topic-turn'

export type { LarkBridgeDeps } from './lark-host-service-types'
const DEFAULT_PATCH_THROTTLE_MS = 3_000

export class LarkBridge {
  private openingSingleCards = 0
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turnUi: LarkTurnUi
  readonly replyInThreadDisabled = new Set<string>()
  private readonly ackReactions: ConnectorAckReactions<string>
  private readonly drainer: LarkReplyDrainer
  private readonly singleCardEnds = new Map<string, Promise<void>>()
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
    this.ackReactions = new ConnectorAckReactions<string>(async (appId, messageId, reactionId) => {
      await deps.getClient(appId)?.deleteReaction(messageId, reactionId)
    }, '[lark-bridge]')
    this.drainer = new LarkReplyDrainer({
      ...deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      hasPrompt: (externalId) => deps.getRouter().promptCards.hasPending(externalId),
      ...bindStatusCardDrainerCallbacks(this.turnUi, deps.stateStore),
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
        // 共享卡的下一次结束事件须等前一次裁剪交付后，再判断是否为最后一条。
        const id = event.kind === 'turn-ended' ? event.conversation.externalId : undefined
        const handling =
          id && this.turnUi.turns.get(id)?.[0]?.meta.singleCard
            ? runSerializedByKey(this.singleCardEnds, id, () => this.handleSeamEvent(event))
            : this.handleSeamEvent(event)
        void handling.catch((err: unknown) => {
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
    clearLarkTopicState()
    this.ackReactions.forget()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    this.turnUi.clearAccount(appId)
    const prefix = `${appId}:`
    ;[...this.replyInThreadDisabled].forEach(
      (k) => k.startsWith(prefix) && this.replyInThreadDisabled.delete(k)
    )
    clearLarkTopicState(appId)
    this.ackReactions.forget(appId)
    this.drainer.clearApp(appId)
  }

  drainReplies = (onlyAppId?: string): Promise<void> => this.drainer.drain(onlyAppId)

  blocksFiles = (externalId: string, turnId: number) =>
    blocksLarkFiles(this.deps.stateStore, externalId, turnId)
  sendFiles = (
    externalId: string,
    replyId: string,
    files: readonly OutboundFileItem[],
    turnId?: number
  ) =>
    sendLarkFiles({
      ...this.deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      drainReplies: (id) => this.drainReplies(id),
      externalId,
      replyId,
      turnId,
      files
    })

  asAsker = (event: LarkInboundMessageEvent): Promise<LarkInboundMessageEvent> =>
    asLarkAsker(event, this.deps.getClient(event.appId))

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  async dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    const single = shouldUseSingleCard(routed)
    const { appId } = routed.app
    if (
      single &&
      this.openingSingleCards +
        this.deps.stateStore.listPendingStatusCards(appId).filter(needsSingleCardSlot).length >=
        MAX_ACTIVE_SINGLE_CARDS
    ) {
      await notifyLarkDispatchFailed(
        this.deps.getClient(appId),
        routed.event.messageId,
        routed.event.messageId
      )
      throw new Error('Too many active Lark requests')
    }
    if (single) {
      this.openingSingleCards++
    }
    try {
      await dispatchLarkInbound(
        {
          deps: this.deps,
          turnUi: this.turnUi,
          ackReactions: this.ackReactions,
          now: this.now,
          replyInThreadDisabled: this.replyInThreadDisabled,
          startWatching: () => this.startWatching()
        },
        routed
      )
    } catch (error: unknown) {
      if (isLarkSendPermissionError(error)) {
        this.deps.onSendOutcome?.(appId, 'missing_permission')
      } else if (!shouldUseSingleCard(routed)) {
        await notifyLarkDispatchFailed(this.deps.getClient(appId), routed.event.messageId)
      }
      await this.ackReactions.clear(appId, [routed.event.messageId])
      throw error
    } finally {
      if (single) {
        this.openingSingleCards--
      }
    }
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    return answerLarkPrompt({
      activeSlot: this.turnUi.activeSlot(prompt.externalId),
      ...this.deps,
      seam: this.deps.seam(),
      client: this.deps.getClient(prompt.appId),
      router: this.deps.getRouter(),
      prompt,
      optionId,
      actorOpenId
    })
  }

  cancelConversation(appId: string, extId: string, msgId?: string, turnId?: number) {
    return cancelLarkConversation(this.deps, this.turnUi, appId, extId, this.now(), msgId, turnId)
  }

  private async handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
      return
    }
    const { externalId } = event.conversation
    const parsed = parseLarkConversationExternalId(externalId)
    if (!parsed) {
      return
    }
    if (event.kind === 'turn-started') {
      this.turnUi.bindTurnId(externalId, event.at, event.deliveryId)
      noteLarkTurn(externalId, event, this.turnUi.turns.get(externalId))
      const slot = this.turnUi.turns.get(externalId)?.find((s) => s.turnId === event.at)
      if (slot?.meta.singleCard) {
        await this.turnUi.persist(slot)
      }
    }
    const client = this.deps.getClient(parsed.appId)
    if (
      client &&
      (await handleLarkPromptSeamEvent({
        ...this.deps,
        client,
        router: this.deps.getRouter(),
        replyInThreadDisabled: this.replyInThreadDisabled,
        appId: parsed.appId,
        activeSlot: this.turnUi.activeSlot(externalId),
        activeTarget: this.turnUi.turns.get(externalId)?.[0]?.meta,
        event
      }))
    ) {
      return
    }
    if (event.kind === 'unlinked') {
      this.turnUi.turns.get(externalId)?.forEach((s) => clearTrailingPatchTimer(s.meta))
      await this.ackReactions.clearConversation(parsed.appId, externalId)
      return
    }
    if (event.kind === 'activity') {
      const single = this.turnUi.activeSlot(externalId)?.meta.singleCard
      if (single && this.deps.getRouter().promptCards.hasPending(externalId)) {
        return
      }
      const { stateStore } = this.deps
      await dispatchLarkActivityPatch({
        ...this.deps,
        turns: this.turnUi.turns,
        externalId,
        event,
        now: this.now,
        patchThrottleMs: this.patchThrottleMs,
        isWatching: () => this.unwatch !== null,
        patchCard: (c, id, msgId, card) =>
          patchLiveStatusCard(
            c,
            stateStore,
            id,
            msgId,
            card,
            single ? () => this.deps.getRouter().promptCards.hasPending(externalId) : undefined
          )
      })
      return
    }
    if (event.kind === 'turn-ended') {
      const card = this.deps.stateStore
        .listPendingStatusCards(parsed.appId, externalId)
        .find((c) => c.singleCardTurnId !== undefined && c.singleCardTurnId === event.turnId)
      if (card) {
        card.singleCardTurnEnded = true
        this.deps.stateStore.upsertPendingStatusCard(card)
      }
      await settleLarkTurnEnd(
        this.turnUi,
        this.ackReactions,
        this.drainer,
        parsed.appId,
        event,
        Boolean(this.deps.replyJournal?.()),
        this.now()
      )
    }
  }
}
