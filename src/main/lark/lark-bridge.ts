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
  deliverLarkAnswer,
  deliverLarkMessage,
  notifyLarkDispatchFailed,
  openLarkGroupThread,
  postLarkPromptCard,
  releaseTurnSlot,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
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
      recallStatusCard: async (client, externalId) => {
        const head = this.turns.get(externalId)?.[0]
        if (head?.statusMessageId) {
          await client.deleteMessage(head.statusMessageId).catch(() => undefined)
          head.statusMessageId = undefined
        }
      },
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
    for (const prev of queue) {
      if (prev.statusMessageId && prev.statusMessageId !== turn.statusMessageId) {
        void client.deleteMessage(prev.statusMessageId).catch(() => undefined)
        prev.statusMessageId = undefined
      }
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
      await releaseTurnSlot(this.turns, client, externalId, turn, false)
      throw error
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      await releaseTurnSlot(this.turns, client, externalId, turn, delivery.outcome === 'accepted')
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

  private async handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
      return
    }
    const { externalId } = event.conversation
    const parsed = parseLarkConversationExternalId(externalId)
    const client = parsed ? this.deps.getClient(parsed.appId) : null
    const queue = this.turns.get(externalId)
    const turn = queue?.[0]
    if (!client || !queue || !turn) {
      return
    }
    if (event.kind === 'activity') {
      const cardTurn = queue.at(-1)
      const now = this.now()
      if (!cardTurn?.statusMessageId || now - cardTurn.lastPatchedAt < this.patchThrottleMs) {
        return
      }
      cardTurn.lastPatchedAt = now
      const card = buildStatusCard({
        statusText: event.text ?? 'Working…',
        botName: cardTurn.botName,
        canStop: true,
        stopValue: { action: 'stop', externalId }
      })
      await client.patchCardMessage(cardTurn.statusMessageId, card).catch(() => undefined)
      return
    }
    if (event.kind === 'prompt' && !event.answered) {
      const registered = await postLarkPromptCard(
        client,
        turn,
        externalId,
        event.prompt,
        this.replyInThreadDisabled
      )
      if (registered) {
        this.deps.getRouter().registerPendingPrompt(registered)
      }
      return
    }
    if (event.kind === 'turn-ended') {
      const ended = queue.shift()!
      if (queue.length === 0) {
        this.turns.delete(externalId)
      }
      if (ended.statusMessageId) {
        await client.deleteMessage(ended.statusMessageId).catch(() => undefined)
        ended.statusMessageId = undefined
      }
      // Outbox-answered turns deliver via drainReplies(); deliver directly only for non-outboxed turns.
      const markdown = !event.stateOnly ? event.lastAssistantMessage?.trim() : undefined
      if (markdown) {
        const tookSec = Math.max(1, Math.round((this.now() - ended.startedAt) / 1_000))
        await deliverLarkAnswer(client, ended, markdown, `${ended.botName} · Took ${tookSec}s`, {
          replyInThreadDisabled: this.replyInThreadDisabled
        }).catch((error: unknown) =>
          console.warn('[lark-bridge] direct turn-end delivery failed', error)
        )
      }
    }
  }
}
