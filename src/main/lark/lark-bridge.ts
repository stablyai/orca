// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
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
  private readonly drainer: LarkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: LarkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.patchThrottleMs = deps.patchThrottleMs ?? DEFAULT_PATCH_THROTTLE_MS
    this.drainer = new LarkReplyDrainer({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      listConnectedAppIds: deps.listConnectedAppIds,
      getBotNameForApp: deps.getBotNameForApp,
      replyJournal: deps.replyJournal,
      replyInThreadDisabled: this.replyInThreadDisabled,
      ...bindStatusCardDrainerCallbacks(this.turns, deps.stateStore),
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
    clearLarkTopicState(this.deps.stateStore)
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    ;[this.turns, this.replyInThreadDisabled].forEach((col) => {
      for (const key of col.keys()) {
        if (key.startsWith(prefix)) {
          col.delete(key)
        }
      }
    })
    clearLarkTopicState(this.deps.stateStore, appId)
    this.drainer.clearApp(appId)
  }

  drainReplies(onlyAppId?: string): Promise<void> {
    return this.drainer.drain(onlyAppId)
  }

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    return this.dispatch(routed).catch((error: unknown) => {
      void notifyLarkDispatchFailed(this.deps.getClient(routed.app.appId), routed.event.messageId)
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
    this.startWatching()
    void client.addReaction(routed.event.messageId, ACK_REACTION_EMOJI).catch(() => undefined)

    const { containerId, statusMessageId, replyToMessageId, existingThread } =
      await openOrReuseLarkContainer({
        client,
        routed,
        stateStore: this.deps.stateStore,
        replyInThreadDisabled: this.replyInThreadDisabled,
        now: this.now()
      })
    const externalId = larkConversationExternalId(routed.app.appId, containerId)
    const now = this.now()
    const turn: ActiveLarkTurnUi = {
      appId: routed.app.appId,
      botName: routed.bot.name,
      chatId: routed.event.chatId,
      replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
      isGroup: routed.isGroup,
      deliveryIds: [routed.event.messageId],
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
      delivery = await deliverLocalMessage(
        seam,
        this.deps.host(),
        { source: 'lark', externalId },
        routed.event.messageId,
        {
          agent: routed.bot.agent,
          target: { kind: 'bot', botId: routed.bot.id },
          prompt: text,
          asker: buildConnectorAsker({ ...routed, text }, topicTurn),
          reply: { account: larkReplyAccount(routed.app.appId) },
          ...(images.length > 0 ? { images } : {})
        }
      )
    } catch (error) {
      await releaseTurnSlot(this.turns, client, externalId, turn, false, this.deps.stateStore)
      throw error
    }
    if (delivery.outcome === 'accepted') {
      topicTurn.markAccepted()
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      await releaseTurnSlot(
        this.turns,
        client,
        externalId,
        turn,
        delivery.outcome === 'accepted',
        this.deps.stateStore
      )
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
    const promptHandled =
      client &&
      (await handleLarkPromptSeamEvent({
        client,
        router: this.deps.getRouter(),
        stateStore: this.deps.stateStore,
        getBotNameForApp: this.deps.getBotNameForApp,
        replyInThreadDisabled: this.replyInThreadDisabled,
        appId: parsed.appId,
        activeTarget: this.turns.get(externalId)?.[0],
        event
      }))
    if (promptHandled) {
      return
    }
    const queue = this.turns.get(externalId)
    if (event.kind === 'activity') {
      const cardTurn = queue?.at(-1)
      const now = this.now()
      if (
        !client ||
        !cardTurn?.statusMessageId ||
        now - cardTurn.lastPatchedAt < this.patchThrottleMs
      ) {
        return
      }
      cardTurn.lastPatchedAt = now
      const card = buildStatusCard({
        statusText: event.text ?? 'Working…',
        botName: cardTurn.botName,
        canStop: true,
        stopValue: { action: 'stop', externalId }
      })
      await patchLiveStatusCard(
        client,
        this.deps.stateStore,
        cardTurn.appId,
        cardTurn.statusMessageId,
        card
      )
    } else if (event.kind === 'turn-ended') {
      const ended = queue?.shift()
      if (queue?.length === 0) {
        this.turns.delete(externalId)
      }
      await this.drainer.handleTurnEnded(parsed.appId, event, ended, this.now())
    }
  }
}
