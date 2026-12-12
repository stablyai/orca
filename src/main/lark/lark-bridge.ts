// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  buildConnectorAsker,
  deliverLarkMessage,
  notifyLarkDispatchFailed,
  openLarkGroupThread,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { handleLarkSeamEvent } from './lark-bridge-events'
import {
  recallAnsweredTurnCards,
  recallSupersededStatusCards,
  releaseTurnSlot,
  sweepOrphanLarkStatusCards
} from './lark-status-cards'
import { buildResolvedPromptCard, buildStatusCard } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { LarkReplyDrainer, larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export { larkReplyAccount } from './lark-reply-drainer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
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
  private readonly persistedLastPatchedAt = new Map<string, number>()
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
      recallStatusCard: (client, externalId, deliveryIds) => {
        this.persistedLastPatchedAt.delete(externalId)
        const parsed = parseLarkConversationExternalId(externalId)
        return recallAnsweredTurnCards(this.turns, client, externalId, deliveryIds, {
          stateStore: deps.stateStore,
          botName: parsed ? deps.getBotNameForApp(parsed.appId) : undefined
        })
      },
      sweepOrphanStatusCards: (journal, client, appId) =>
        sweepOrphanLarkStatusCards({
          turns: this.turns,
          persistedLastPatchedAt: this.persistedLastPatchedAt,
          stateStore: deps.stateStore,
          journal,
          client,
          appId,
          botName: deps.getBotNameForApp(appId)
        }),
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatch = seam.watch(this.deps.host(), (event) => {
      void this.handleSeamEvent(event).catch((err: unknown) =>
        console.warn('[lark-bridge] seam event error', err)
      )
    })
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.turns.clear()
    this.persistedLastPatchedAt.clear()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.turns.keys()) {
      if (key.startsWith(prefix)) {
        this.turns.delete(key)
      }
    }
    for (const key of this.persistedLastPatchedAt.keys()) {
      if (key.startsWith(prefix)) {
        this.persistedLastPatchedAt.delete(key)
      }
    }
    for (const key of this.replyInThreadDisabled) {
      if (key.startsWith(prefix)) {
        this.replyInThreadDisabled.delete(key)
      }
    }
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
    this.startWatching()
    void client.addReaction(routed.event.messageId, 'EYES').catch(() => undefined)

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
    if (!turn.statusMessageId) {
      const card = buildStatusCard({
        statusText: 'Thinking…',
        botName: routed.bot.name,
        canStop: true,
        stopValue: { action: 'stop', externalId }
      })
      turn.statusMessageId = (
        await deliverLarkMessage(client, turn, 'interactive', card, {
          replyInThreadDisabled: this.replyInThreadDisabled
        }).catch(() => null)
      )?.messageId
    }
    // Recall earlier live status cards while keeping per-turn slots in FIFO order so turn 1 ending preserves turn 2.
    const queue = this.turns.get(externalId) ?? []
    const recalledPersistedDeliveryIds = recallSupersededStatusCards({
      queue,
      stateStore: this.deps.stateStore,
      client,
      appId: routed.app.appId,
      externalId,
      botName: routed.bot.name,
      keepMessageId: turn.statusMessageId
    })
    if (turn.statusMessageId) {
      this.deps.stateStore.upsertPendingStatusCard({
        appId: routed.app.appId,
        externalId,
        messageId: turn.statusMessageId,
        deliveryIds: turn.deliveryIds,
        createdAt: now
      })
    }
    queue.push(turn)
    this.turns.set(externalId, queue)

    const asker = buildConnectorAsker(routed)
    const reply = { account: larkReplyAccount(routed.app.appId) }
    const key = { source: 'lark' as const, externalId }
    const host = this.deps.host()
    const sendPromise = seam.linkedChat(key, routed.bot.id)
      ? seam.send(host, key, routed.event.messageId, { text: routed.text, asker, reply })
      : seam
          .start(host, key, routed.event.messageId, {
            agent: routed.bot.agent,
            target: { kind: routed.isGroup ? 'bot' : 'bot-chat', botId: routed.bot.id },
            prompt: routed.text,
            asker,
            reply
          })
          .then((s) => s.initial)
    let delivery
    try {
      delivery = await sendPromise
    } catch (error) {
      await releaseTurnSlot(this.turns, client, externalId, turn, false, {
        stateStore: this.deps.stateStore
      })
      throw error
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      await releaseTurnSlot(this.turns, client, externalId, turn, delivery.outcome === 'accepted', {
        stateStore: this.deps.stateStore,
        recalledPersistedDeliveryIds
      })
    }
  }

  async answerPrompt(
    prompt: LarkPendingPrompt,
    optionId: string,
    actorOpenId: string
  ): Promise<boolean> {
    const seam = this.deps.seam()
    const delivery = seam
      ? await seam.answer(
          this.deps.host(),
          { source: 'lark', externalId: prompt.externalId },
          prompt.promptId,
          optionId
        )
      : null
    if (delivery?.outcome !== 'accepted') {
      return false
    }
    const resolved = buildResolvedPromptCard({
      title: prompt.title,
      resolutionText: `Answered by ${actorOpenId}: **${optionId}**`
    })
    void this.deps
      .getClient(prompt.appId)
      ?.patchCardMessage(prompt.openMessageId, resolved)
      .catch(() => undefined)
    return true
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

  private handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    return handleLarkSeamEvent(
      {
        turns: this.turns,
        persistedLastPatchedAt: this.persistedLastPatchedAt,
        replyInThreadDisabled: this.replyInThreadDisabled,
        stateStore: this.deps.stateStore,
        getClient: this.deps.getClient,
        getBotNameForApp: this.deps.getBotNameForApp,
        getRouter: this.deps.getRouter,
        now: this.now,
        patchThrottleMs: this.patchThrottleMs
      },
      event
    )
  }
}
