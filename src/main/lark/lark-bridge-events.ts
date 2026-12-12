// Handles ExternalConversationSeam events (activity, prompts, turn-ended) for LarkBridge.
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import {
  deliverLarkAnswer,
  postLarkPromptCard,
  resolveLarkDeliveryTarget,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import { closeLarkStatusCard, patchLarkTurnActivityCard } from './lark-status-cards'

export type LarkSeamEventContext = {
  turns: Map<string, ActiveLarkTurnUi[]>
  persistedLastPatchedAt: Map<string, number>
  replyInThreadDisabled: Set<string>
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  getBotNameForApp: (appId: string) => string
  getRouter: () => LarkRouter
  now: () => number
  patchThrottleMs: number
}

export async function handleLarkSeamEvent(
  ctx: LarkSeamEventContext,
  event: ConversationSnapshot | ConversationEvent
): Promise<void> {
  if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
    return
  }
  const { externalId } = event.conversation
  const parsed = parseLarkConversationExternalId(externalId)
  const client = parsed ? ctx.getClient(parsed.appId) : null
  if (!parsed || !client) {
    return
  }
  const queue = ctx.turns.get(externalId)
  const turn = queue?.[0]
  const persistedCards = !turn
    ? ctx.stateStore.listPendingStatusCards(parsed.appId, externalId)
    : []
  if (!turn && persistedCards.length === 0) {
    return
  }
  if (event.kind === 'activity') {
    await patchLarkTurnActivityCard({
      queue,
      persistedCards,
      persistedLastPatchedAt: ctx.persistedLastPatchedAt,
      client,
      externalId,
      statusText: event.text ?? 'Working…',
      botName: ctx.getBotNameForApp(parsed.appId),
      now: ctx.now(),
      patchThrottleMs: ctx.patchThrottleMs
    })
    return
  }
  if (event.kind === 'prompt' && !event.answered) {
    const target =
      turn ??
      resolveLarkDeliveryTarget(
        ctx.stateStore,
        parsed.appId,
        externalId,
        ctx.getBotNameForApp(parsed.appId)
      )
    if (!target) {
      return
    }
    const registered = await postLarkPromptCard(
      client,
      target,
      externalId,
      event.prompt,
      ctx.replyInThreadDisabled
    )
    if (registered) {
      ctx.getRouter().registerPendingPrompt(registered)
    }
    return
  }
  if (event.kind === 'turn-ended') {
    if (!queue || !turn) {
      if (!event.stateOnly) {
        const botName = ctx.getBotNameForApp(parsed.appId)
        for (const card of persistedCards) {
          ctx.stateStore.removePendingStatusCard(parsed.appId, card.messageId)
          await closeLarkStatusCard(client, card.messageId, botName)
        }
        ctx.persistedLastPatchedAt.delete(externalId)
      }
      return
    }
    const ended = queue.shift()!
    if (queue.length === 0) {
      ctx.turns.delete(externalId)
    }
    if (ended.statusMessageId) {
      const cardId = ended.statusMessageId
      ended.statusMessageId = undefined
      ctx.stateStore.removePendingStatusCard(ended.appId, cardId)
      await closeLarkStatusCard(client, cardId, ended.botName)
    }
    // Outbox-answered turns deliver via drainReplies(); deliver directly only for non-outboxed turns.
    const markdown = !event.stateOnly ? event.lastAssistantMessage?.trim() : undefined
    if (markdown) {
      const tookSec = Math.max(1, Math.round((ctx.now() - ended.startedAt) / 1_000))
      await deliverLarkAnswer(client, ended, markdown, `${ended.botName} · Took ${tookSec}s`, {
        replyInThreadDisabled: ctx.replyInThreadDisabled
      }).catch((error: unknown) =>
        console.warn('[lark-bridge] direct turn-end delivery failed', error)
      )
    }
  }
}
