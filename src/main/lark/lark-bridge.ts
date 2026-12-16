// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { hasLarkMessageAttachments, prepareLarkInboundMessage } from './lark-attachments'
import {
  buildConnectorAsker,
  notifyLarkDispatchFailed,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { answerLarkPrompt, handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import { buildStatusCard } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { LarkReplyDrainer, larkReplyAccount } from './lark-reply-drainer'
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
  openOrReuseLarkContainer,
  resolveLarkTopicTurnContext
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
  getRouter: () => LarkRouter
  replyJournal?: () => ConnectorReplyJournal | null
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
    this.turns.clear()
    clearLarkTopicState()
    this.ackReactions.forget()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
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
      await notifyLarkDispatchFailed(this.deps.getClient(routed.app.appId), routed.event.messageId)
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
    let text = routed.text
    let images: string[] = []
    if (hasLarkMessageAttachments(routed.event.msgType, routed.event.content)) {
      const prepared = await prepareLarkInboundMessage({
        client,
        event: routed.event,
        text,
        agent: routed.bot.agent,
        ensureChat: () => this.deps.host().chat?.ensure()
      })
      if (!prepared.text) {
        return
      }
      ;({ text, images } = prepared)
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
    const topicTurn = await resolveLarkTopicTurnContext({
      ...this.deps,
      client,
      seam,
      containerId,
      externalId,
      routed,
      text,
      hasImages: images.length > 0,
      existingThread,
      timeoutMs: this.deps.topicHistoryTimeoutMs,
      now: this.now
    })
    text = topicTurn.text
    let delivery
    try {
      const conv = { source: 'lark' as const, externalId }
      delivery = await deliverLocalMessage(seam, this.deps.host(), conv, messageId, {
        agent: routed.bot.agent,
        target: { kind: 'bot', botId: routed.bot.id },
        prompt: text,
        asker: buildConnectorAsker({ ...routed, text }, topicTurn),
        reply: { account: larkReplyAccount(appId) },
        ...(images.length > 0 ? { images } : {})
      })
    } catch (error) {
      await releaseTurnSlot(this.turns, client, externalId, turn, false, this.deps.stateStore)
      throw error
    }
    const accepted = delivery.outcome === 'accepted'
    if (accepted) {
      topicTurn.markAccepted()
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
      await this.ackReactions.clearConversation(parsed.appId, externalId)
      return
    }
    if (event.kind === 'activity') {
      const cardTurn = queue?.at(-1)
      const statusId = cardTurn?.statusMessageId
      const now = this.now()
      if (!client || !statusId || now - cardTurn.lastPatchedAt < this.patchThrottleMs) {
        return
      }
      cardTurn.lastPatchedAt = now
      const card = buildStatusCard({
        statusText: event.text ?? 'Working…',
        botName: cardTurn.botName,
        canStop: true,
        stopValue: { action: 'stop', externalId }
      })
      await patchLiveStatusCard(client, this.deps.stateStore, cardTurn.appId, statusId, card)
    } else if (event.kind === 'turn-ended') {
      const ended = queue?.shift()
      if (queue?.length === 0) {
        this.turns.delete(externalId)
      }
      await this.drainer.handleTurnEnded(parsed.appId, event, ended, this.now())
    }
  }
}
