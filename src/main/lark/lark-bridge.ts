// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { LarkAckReactions } from './lark-ack-reactions'
import { hasLarkMessageAttachments, prepareLarkInboundMessage } from './lark-attachments'
import {
  buildConnectorAsker,
  notifyLarkDispatchFailed,
  openLarkGroupThread,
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
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'

export { larkReplyAccount } from './lark-reply-drainer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  resolveActorName?: (appId: string, openId: string) => string
  getRouter: () => LarkRouter
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
}

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turns = new Map<string, ActiveLarkTurnUi[]>()
  private readonly replyInThreadDisabled = new Set<string>()
  private readonly drainer: LarkReplyDrainer
  private readonly ackReactions = new LarkAckReactions((appId) => this.deps.getClient(appId))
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
    this.ackReactions.forgetAll()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.turns.keys()) {
      if (key.startsWith(prefix)) {
        this.turns.delete(key)
      }
    }
    for (const key of this.replyInThreadDisabled) {
      if (key.startsWith(prefix)) {
        this.replyInThreadDisabled.delete(key)
      }
    }
    this.ackReactions.forgetApp(appId)
    this.drainer.clearApp(appId)
  }

  drainReplies(onlyAppId?: string): Promise<void> {
    return this.drainer.drain(onlyAppId)
  }

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    return this.dispatch(routed).catch((error: unknown) => {
      void notifyLarkDispatchFailed(this.deps.getClient(routed.app.appId), routed.event.messageId)
      void this.ackReactions.clear(routed.app.appId, [routed.event.messageId])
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
    this.ackReactions.add(client, routed.app.appId, routed.event.messageId)

    let containerId = routed.event.chatId
    let statusMessageId: string | undefined
    let replyToMessageId: string | undefined = routed.event.messageId
    if (routed.isGroup && routed.existingThreadId) {
      containerId = routed.existingThreadId
      replyToMessageId = routed.existingRootMessageId ?? routed.event.messageId
    } else if (routed.isGroup) {
      const opened = await openLarkGroupThread(client, routed, this.replyInThreadDisabled)
      containerId = opened.threadId
      statusMessageId = opened.statusMessageId
      this.deps.stateStore.upsertThread({
        appId: routed.app.appId,
        threadId: opened.threadId,
        rootMessageId: routed.event.messageId,
        chatId: routed.event.chatId,
        botId: routed.bot.id,
        now: this.now()
      })
    }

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

    const sendPromise = deliverLocalMessage(
      seam,
      this.deps.host(),
      { source: 'lark', externalId },
      routed.event.messageId,
      {
        agent: routed.bot.agent,
        target: { kind: 'bot', botId: routed.bot.id },
        prompt: text,
        asker: buildConnectorAsker({ ...routed, text }),
        reply: { account: larkReplyAccount(routed.app.appId) },
        ...(images.length > 0 ? { images } : {})
      }
    )
    let delivery
    try {
      delivery = await sendPromise
    } catch (error) {
      await releaseTurnSlot(this.turns, client, externalId, turn, false, this.deps.stateStore)
      throw error
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      const merged = await releaseTurnSlot(
        this.turns,
        client,
        externalId,
        turn,
        delivery.outcome === 'accepted',
        this.deps.stateStore
      )
      // A merged message keeps its reaction until the running turn it joined ends.
      await this.ackReactions.clear(routed.app.appId, merged ? [] : turn.deliveryIds)
    }
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    return answerLarkPrompt({
      seam: this.deps.seam(),
      host: this.deps.host,
      client: this.deps.getClient(prompt.appId),
      router: this.deps.getRouter(),
      resolveActorName: this.deps.resolveActorName,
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
    // Resolve a provisional rootMessageId card click to its canonical threadId conversation.
    const thread = this.deps.stateStore.findThread(appId, { rootMessageId: parsed.containerId })
    const canonicalExternalId = thread
      ? larkConversationExternalId(appId, thread.threadId)
      : externalId
    const delivery = await seam.cancel(
      this.deps.host(),
      { source: 'lark', externalId: canonicalExternalId },
      `stop_${appId}_${this.now()}`
    )
    return delivery.outcome === 'accepted'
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
    if (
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
    ) {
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
      return
    }
    if (event.kind !== 'turn-ended') {
      return
    }
    const ended = queue?.shift()
    if (queue && queue.length === 0) {
      this.turns.delete(externalId)
    }
    await this.drainer.handleTurnEnded(parsed.appId, event, ended, this.now())
    await this.ackReactions.clear(parsed.appId, ended?.deliveryIds ?? [])
  }
}
