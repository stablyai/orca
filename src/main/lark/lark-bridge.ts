// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { clearTrailingPatchTimer, dispatchLarkActivityPatch } from './lark-activity-patch'
import { notifyLarkDispatchFailed } from './lark-bridge-delivery'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { LarkAppAbortMap } from './lark-http-response'
import { prepareLarkInboundContent } from './lark-merge-forward'
import { isLarkSendPermissionError } from './lark-send-permission'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { sendLarkFiles } from './lark-outbound-files'
import { answerLarkPrompt, handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage } from './lark-router'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { cancelLarkConversation, settleLarkTurnEnd } from './lark-status-card-updater'
import {
  bindStatusCardDrainerCallbacks,
  createLarkTurnUi,
  openLarkMessageTurn,
  releaseLarkTurn,
  type LarkTurnUi
} from './lark-status-cards'
import {
  clearLarkTopicState,
  deliverLarkTopicTurn,
  openOrReuseLarkContainer
} from './lark-topic-turn'

export type { LarkBridgeDeps } from './lark-bridge-types'

const DEFAULT_PATCH_THROTTLE_MS = 3_000
const ACK_REACTION_EMOJI = 'OnIt'

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turnUi: LarkTurnUi
  private readonly replyInThreadDisabled = new Set<string>()
  private readonly ackReactions: ConnectorAckReactions<string>
  private readonly drainer: LarkReplyDrainer
  private readonly appAborts = new LarkAppAbortMap()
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
      ...bindStatusCardDrainerCallbacks(this.turnUi, deps.stateStore),
      clearAckReactions: (appId, messageIds) => this.ackReactions.clear(appId, messageIds),
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  /** `replay`: an app just connected, so watch afresh (before releasing the old watch): its new
   *  snapshot replays prompts pending for that app, which had no client before. */
  startWatching(replay = false): void {
    const seam = this.unwatch && !replay ? null : this.deps.seam()
    if (seam) {
      this.unwatch = rewatchLocal(seam, this.deps.host(), this.unwatch, (event) => {
        void this.handleSeamEvent(event).catch((err: unknown) =>
          console.warn('[lark-bridge] seam event error', err)
        )
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.appAborts.abortAll()
    this.turnUi.clearAccount()
    clearLarkTopicState()
    this.ackReactions.forget()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    this.appAborts.abort(appId)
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

  sendFiles = (externalId: string, replyId: string, files: readonly OutboundFileItem[]) =>
    sendLarkFiles({
      ...this.deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      drainReplies: (id) => this.drainReplies(id),
      externalId,
      replyId,
      files
    })

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  async dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const { appId } = routed.app
    const client = this.deps.getClient(appId)
    if (!seam || !client) {
      return
    }
    const signal = this.appAborts.signalFor(appId)
    const isConnected = () => !signal.aborted && this.deps.getClient(appId) === client
    try {
      await this.dispatch(routed, seam, client, signal, isConnected)
    } catch (error: unknown) {
      if (!isConnected()) {
        return
      }
      if (isLarkSendPermissionError(error)) {
        this.deps.onSendOutcome?.(appId, 'missing_permission')
      } else {
        await notifyLarkDispatchFailed(this.deps.getClient(appId), routed.event.messageId)
      }
      await this.ackReactions.clear(appId, [routed.event.messageId])
      throw error
    }
  }

  private async dispatch(
    routed: LarkRoutedMessage,
    seam: ExternalConversationSeam,
    client: LarkRestClient,
    signal: AbortSignal,
    isConnected: () => boolean
  ): Promise<void> {
    const { appId } = routed.app
    const prepared = await prepareLarkInboundContent({
      client,
      routed,
      stateStore: this.deps.stateStore,
      resolveLocalBotName: this.deps.resolveLocalBotName,
      ensureChat: () => this.deps.host().chat?.ensure(),
      signal
    })
    if (!prepared || !isConnected()) {
      return
    }
    const { messageId } = routed.event
    this.startWatching()
    const ack = client.addReaction(messageId, ACK_REACTION_EMOJI).then((r) => r.reactionId || null)
    this.ackReactions.track(appId, messageId, ack)
    const { containerId, statusMessageId, replyToMessageId, existingThread } =
      await openOrReuseLarkContainer({
        client,
        routed,
        stateStore: this.deps.stateStore,
        replyInThreadDisabled: this.replyInThreadDisabled,
        now: this.now()
      })
    if (!isConnected()) {
      return
    }
    const externalId = larkConversationExternalId(appId, containerId)
    this.ackReactions.setConversation(appId, messageId, externalId)
    const existing = statusMessageId ? undefined : this.turnUi.activeSlot(externalId)
    const openTurn = () =>
      openLarkMessageTurn(
        this.turnUi,
        this.deps.stateStore,
        client,
        routed,
        externalId,
        statusMessageId,
        replyToMessageId
      )
    const turn = existing ? undefined : await openTurn()
    const releaseTurn = (inTurn = false) =>
      turn ? releaseLarkTurn(this.turnUi, externalId, turn, inTurn) : Promise.resolve()
    if (!isConnected()) {
      return void (await releaseTurn())
    }
    const { delivery, markAccepted } = await deliverLarkTopicTurn({
      ...this.deps,
      client,
      host: this.deps.host(),
      seam,
      containerId,
      externalId,
      routed,
      text: prepared.text,
      images: prepared.images,
      forwardedContext: prepared.context,
      forwardedNote: prepared.note,
      existingThread,
      timeoutMs: this.deps.topicHistoryTimeoutMs,
      signal,
      isConnected,
      now: this.now
    }).catch(async (error: unknown) => {
      await releaseTurn()
      throw error
    })
    if (!delivery) {
      return void (await releaseTurn())
    }
    if (delivery.outcome === 'accepted') {
      markAccepted()
      if (!isConnected() || (existing && (await this.turnUi.joinSlot(existing, messageId)))) {
        return
      }
      if (!turn) {
        await openTurn()
      } else if (delivery.inTurn) {
        await releaseTurn(true)
      }
      return
    }
    await releaseTurn()
    await this.ackReactions.clear(appId, [messageId])
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    return answerLarkPrompt({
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
      const { stateStore } = this.deps
      await dispatchLarkActivityPatch({
        ...this.deps,
        turns: this.turnUi.turns,
        externalId,
        event,
        now: this.now,
        patchThrottleMs: this.patchThrottleMs,
        isWatching: () => this.unwatch !== null,
        patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, stateStore, id, msgId, card)
      })
      return
    }
    if (event.kind === 'turn-ended') {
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
