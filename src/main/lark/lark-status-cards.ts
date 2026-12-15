// Lifecycle helpers for Lark Thinking/Stop status cards across live turns and process restarts.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { deliverLarkMessage, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import { isLarkTransientError } from './lark-http-transport'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { pairKey } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'

// Only one DELETE per card when turn end and outbox drain race, even if the client reconnects.
const recallsInFlight = new WeakMap<LarkStateStore, Set<string>>()

/** Leave transient failures for the next orphan sweep without blocking answer delivery. */
export async function deletePendingStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore | undefined,
  appId: string,
  messageId: string
): Promise<void> {
  if (!stateStore) {
    await client.deleteMessage(messageId).catch(() => undefined)
    return
  }
  let inFlight = recallsInFlight.get(stateStore)
  if (!inFlight) {
    inFlight = new Set<string>()
    recallsInFlight.set(stateStore, inFlight)
  }
  const key = pairKey(appId, messageId)
  if (inFlight.has(key) || !stateStore.hasPendingStatusCard(appId, messageId)) {
    return
  }
  inFlight.add(key)
  try {
    await client.deleteMessage(messageId)
  } catch (error) {
    if (isLarkTransientError(error)) {
      return
    }
  } finally {
    inFlight.delete(key)
  }
  stateStore.removePendingStatusCard(appId, messageId)
}

/** Posts a Thinking/Stop card if absent, recalls superseded cards, and persists the active card. */
export async function activateTurnStatusCard(params: {
  turns: Map<string, ActiveLarkTurnUi[]>
  turn: ActiveLarkTurnUi
  signal?: AbortSignal
  externalId: string
  stateStore: LarkStateStore
  client: LarkRestClient
  replyInThreadDisabled: Set<string>
}): Promise<void> {
  const { turns, turn, externalId, stateStore, client, replyInThreadDisabled } = params
  if (!turn.statusMessageId && !params.signal?.aborted) {
    const card = buildStatusCard({
      statusText: 'Thinking…',
      botName: turn.botName,
      canStop: true,
      stopValue: { action: 'stop', externalId }
    })
    turn.statusMessageId = (
      await deliverLarkMessage(client, turn, 'interactive', card, { replyInThreadDisabled }).catch(
        () => null
      )
    )?.messageId
  }
  if (params.signal?.aborted) {
    const cardId = turn.statusMessageId
    if (cardId) {
      turn.statusMessageId = undefined
      // Record it first so the orphan sweep retries a failed recall; its delivery never ran.
      stateStore.upsertPendingStatusCard({
        appId: turn.appId,
        externalId,
        messageId: cardId,
        deliveryIds: turn.deliveryIds,
        createdAt: turn.startedAt
      })
      await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
    }
    return
  }
  // Recall earlier live status cards only when a replacement card was posted, keeping per-turn FIFO slots.
  const queue = turns.get(externalId) ?? []
  if (turn.statusMessageId) {
    for (const prev of queue) {
      if (prev.statusMessageId && prev.statusMessageId !== turn.statusMessageId) {
        const oldId = prev.statusMessageId
        prev.statusMessageId = undefined
        void deletePendingStatusCard(client, stateStore, turn.appId, oldId)
      }
    }
    for (const persisted of stateStore.listPendingStatusCards(turn.appId, externalId)) {
      if (persisted.messageId !== turn.statusMessageId) {
        void deletePendingStatusCard(client, stateStore, turn.appId, persisted.messageId)
      }
    }
    stateStore.upsertPendingStatusCard({
      appId: turn.appId,
      externalId,
      messageId: turn.statusMessageId,
      deliveryIds: turn.deliveryIds,
      createdAt: turn.startedAt
    })
  }
  queue.push(turn)
  turns.set(externalId, queue)
}

export async function releaseTurnSlot(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  turn: ActiveLarkTurnUi,
  mergeIntoRunning: boolean,
  stateStore?: LarkStateStore
): Promise<void> {
  const queue = turns.get(externalId)
  const idx = queue ? queue.indexOf(turn) : -1
  if (queue && idx !== -1) {
    queue.splice(idx, 1)
  }
  const running = mergeIntoRunning ? queue?.at(-1) : undefined
  if (running) {
    running.deliveryIds.push(...turn.deliveryIds)
    if (turn.statusMessageId) {
      running.statusMessageId = turn.statusMessageId
      running.lastPatchedAt = turn.lastPatchedAt
      stateStore?.upsertPendingStatusCard({
        appId: running.appId,
        externalId,
        messageId: running.statusMessageId,
        deliveryIds: running.deliveryIds,
        createdAt: running.startedAt
      })
    }
    return
  }
  if (queue && queue.length === 0) {
    turns.delete(externalId)
  }
  if (turn.statusMessageId) {
    const cardId = turn.statusMessageId
    turn.statusMessageId = undefined
    await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
  }
}

/** Recalls only the answered turn's card (in-memory or persisted from before restart): once that turn
 *  has ended, the queue head is the next turn, whose card and Stop button must stay until its own answer arrives. */
export async function recallAnsweredTurnCards(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore
): Promise<void> {
  const answered = new Set(deliveryIds)
  const attempted = new Set<string>()
  // Copy the queue and clear each card before awaiting: a turn-ended can shift it meanwhile.
  for (const turn of Array.from(turns.get(externalId) ?? [])) {
    const cardId = turn.statusMessageId
    if (cardId && turn.deliveryIds.some((id) => answered.has(id))) {
      turn.statusMessageId = undefined
      attempted.add(cardId)
      await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
    }
  }
  const parsed = stateStore ? parseLarkConversationExternalId(externalId) : null
  if (!parsed || !stateStore) {
    return
  }
  for (const card of stateStore.listPendingStatusCards(parsed.appId, externalId)) {
    if (!attempted.has(card.messageId) && card.deliveryIds.some((id) => answered.has(id))) {
      await deletePendingStatusCard(client, stateStore, card.appId, card.messageId)
    }
  }
}

/** Closes pre-restart persisted status cards whose deliveries are no longer owed in the reply journal. */
export async function sweepOrphanLarkStatusCards(
  turns: Map<string, ActiveLarkTurnUi[]>,
  stateStore: LarkStateStore,
  journal: ConnectorReplyJournal,
  client: LarkRestClient,
  appId: string
): Promise<void> {
  const persisted = stateStore.listPendingStatusCards(appId)
  if (persisted.length === 0) {
    return
  }
  const liveCardIds = new Set<string>()
  for (const queue of turns.values()) {
    for (const turn of queue) {
      if (turn.appId === appId && turn.statusMessageId) {
        liveCardIds.add(turn.statusMessageId)
      }
    }
  }
  const candidates = persisted.filter((card) => !liveCardIds.has(card.messageId))
  if (candidates.length === 0) {
    return
  }
  const account = larkReplyAccount(appId)
  const rows = await journal.read()
  const owedDeliveries = new Set(
    rows.filter((row) => row.account === account).map((row) => row.deliveryId)
  )
  for (const card of candidates) {
    if (card.deliveryIds.every((id) => !owedDeliveries.has(id))) {
      await deletePendingStatusCard(client, stateStore, appId, card.messageId)
    }
  }
}
