// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { prepareLarkRoutedMessage } from './lark-attachments'
import { notifyLarkDispatchFailed, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import { answerLarkPrompt, handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import {
  clearTrailingPatchTimer,
  clearTurnsTimers,
  dispatchLarkActivityPatch
} from './lark-activity-patch'
import { isLarkSendPermissionError, type LarkSendOutcome } from './lark-send-permission'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import {
  activateTurnStatusCard,
  bindStatusCardDrainerCallbacks,
  patchLiveStatusCard,
  releaseTurnSlot
} from './lark-status-cards'
import {
  clearLarkTopicState,
  deliverLarkTopicTurn,
  openOrReuseLarkContainer
} from './lark-topic-turn'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'

export { larkReplyAccount } from './lark-reply-drainer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000
const ACK_REACTION_EMOJI = 'OnIt'

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  resolveLocalBotName?: (appId: string) => string | undefined
  resolveActorName?: (appId: string, openId: string) => string
  /** Whether the app is still bound to this bot and the person may ask it; gates quoted attachments. */
  canAsk?: (appId: string, botId: string, openId: string) => boolean
  getRouter: () => LarkRouter
  replyJournal?: () => ConnectorReplyJournal | null
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
  topicHistoryTimeoutMs?: number
}

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turns = new Map<string, ActiveLarkTurnUi[]>()
  private readonly replyInThreadDisabled = new Set<string>()
  private readonly ackReactions: ConnectorAckReactions<string>
  private readonly drainer: LarkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: LarkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.patchThrottleMs = deps.patchThrottleMs ?? DEFAULT_PATCH_THROTTLE_MS
    this.ackReactions = new ConnectorAckReactions<string>(async (appId, messageId, reactionId) => {
      await deps.getClient(appId)?.deleteReaction(messageId, reactionId)
    }, '[lark-bridge]')
    this.drainer = new LarkReplyDrainer({
      ...deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      ...bindStatusCardDrainerCallbacks(this.turns, deps.stateStore),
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
    clearTurnsTimers(this.turns)
    this.turns.clear()
    clearLarkTopicState()
    this.ackReactions.forget()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    clearTurnsTimers(this.turns, prefix)
    for (const store of [this.turns, this.replyInThreadDisabled] as const) {
      for (const key of store.keys()) {
        if (key.startsWith(prefix)) {
          store.delete(key)
        }
      }
    }
    clearLarkTopicState(appId)
    this.ackReactions.forget(appId)
    this.drainer.clearApp(appId)
  }

  drainReplies(onlyAppId?: string): Promise<void> {
    return this.drainer.drain(onlyAppId)
  }

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    return this.dispatch(routed).catch(async (error: unknown) => {
      if (isLarkSendPermissionError(error)) {
        this.deps.onSendOutcome?.(routed.app.appId, 'missing_permission')
      } else {
        await notifyLarkDispatchFailed(
          this.deps.getClient(routed.app.appId),
          routed.event.messageId
        )
      }
      await this.ackReactions.clear(routed.app.appId, [routed.event.messageId])
      throw error
    })
  }

  private async dispatch(routed: LarkRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.app.appId)
    if (!seam || !client) {
      return
    }
    const prepared = await prepareLarkRoutedMessage(client, routed, {
      ensureChat: () => this.deps.host().chat?.ensure(),
      canAsk: this.deps.canAsk
    })
    if (!prepared) {
      return
    }
    const { appId } = routed.app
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
    const externalId = larkConversationExternalId(appId, containerId)
    this.ackReactions.setConversation(appId, messageId, externalId)
    const now = this.now()
    const turn: ActiveLarkTurnUi = {
      appId,
      botName: routed.bot.name,
      chatId: routed.event.chatId,
      replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
      isGroup: routed.isGroup,
      deliveryIds: [messageId],
      statusMessageId,
      lastPatchedAt: now,
      startedAt: now
    }
    await activateTurnStatusCard({
      turns: this.turns,
      turn,
      externalId,
      stateStore: this.deps.stateStore,
      client,
      replyInThreadDisabled: this.replyInThreadDisabled
    })
    // A quoted author can lose access while the thread and status card are posted.
    const message = prepared.recheckQuote ? prepared.recheckQuote() : prepared
    if (!message) {
      // Activation recalled a running turn's card; hand it this one so its Stop stays.
      await releaseTurnSlot(this.turns, client, externalId, turn, 'card', this.deps.stateStore)
      return
    }
    const { text, images } = message
    let result: Awaited<ReturnType<typeof deliverLarkTopicTurn>>
    try {
      result = await deliverLarkTopicTurn({
        ...this.deps,
        client,
        host: this.deps.host(),
        seam,
        containerId,
        externalId,
        routed,
        text,
        images,
        existingThread,
        timeoutMs: this.deps.topicHistoryTimeoutMs,
        now: this.now
      })
    } catch (error) {
      await releaseTurnSlot(this.turns, client, externalId, turn, false, this.deps.stateStore)
      throw error
    }
    const { delivery, markAccepted } = result
    const accepted = delivery.outcome === 'accepted'
    if (accepted) {
      markAccepted()
    }
    if (!accepted || delivery.inTurn) {
      await releaseTurnSlot(this.turns, client, externalId, turn, accepted, this.deps.stateStore)
      if (!accepted) {
        await this.ackReactions.clear(appId, [messageId])
      }
    }
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    const { seam, host, getClient, getRouter, resolveActorName } = this.deps
    return answerLarkPrompt({
      seam: seam(),
      host,
      client: getClient(prompt.appId),
      router: getRouter(),
      resolveActorName,
      prompt,
      optionId,
      actorOpenId
    })
  }

  async cancelConversation(appId: string, externalId: string): Promise<boolean> {
    const seam = this.deps.seam()
    const parsed = parseLarkConversationExternalId(externalId)
    if (!seam || !parsed || parsed.appId !== appId) {
      return false
    }
    const thread = this.deps.stateStore.findThread(appId, { rootMessageId: parsed.containerId })
    const canonical = thread ? larkConversationExternalId(appId, thread.threadId) : externalId
    const res = await seam.cancel(
      this.deps.host(),
      { source: 'lark', externalId: canonical },
      `stop_${appId}_${this.now()}`
    )
    return res.outcome === 'accepted'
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
    const client = this.deps.getClient(parsed.appId)
    const queue = this.turns.get(externalId)
    if (
      client &&
      (await handleLarkPromptSeamEvent({
        client,
        router: this.deps.getRouter(),
        stateStore: this.deps.stateStore,
        getBotNameForApp: this.deps.getBotNameForApp,
        replyInThreadDisabled: this.replyInThreadDisabled,
        appId: parsed.appId,
        activeTarget: queue?.[0],
        event
      }))
    ) {
      return
    }
    if (event.kind === 'unlinked') {
      queue?.forEach(clearTrailingPatchTimer)
      await this.ackReactions.clearConversation(parsed.appId, externalId)
      return
    }
    if (event.kind === 'activity') {
      await dispatchLarkActivityPatch({
        turns: this.turns,
        externalId,
        event,
        stateStore: this.deps.stateStore,
        now: this.now,
        patchThrottleMs: this.patchThrottleMs,
        getClient: this.deps.getClient,
        isWatching: () => this.unwatch !== null,
        patchCard: (c, appId, msgId, card) =>
          patchLiveStatusCard(c, this.deps.stateStore, appId, msgId, card)
      })
    } else if (event.kind === 'turn-ended') {
      const ended = queue?.shift()
      if (ended) {
        clearTrailingPatchTimer(ended)
      }
      if (queue?.length === 0) {
        this.turns.delete(externalId)
      }
      await this.drainer.handleTurnEnded(parsed.appId, event, ended, this.now())
    }
  }
}
