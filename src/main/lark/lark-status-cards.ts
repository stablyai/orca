// Lifecycle helpers for Lark Thinking/Stop status cards across live turns and process restarts.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ActiveLarkTurnUi } from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import { parseLarkConversationExternalId } from './lark-message-text'
import { larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

/** Recalls a status card; if recall is rejected (e.g. tenant recall window elapsed), patches it closed. */
export async function closeLarkStatusCard(
  client: LarkRestClient,
  messageId: string,
  fallbackBotName?: string
): Promise<void> {
  try {
    await client.deleteMessage(messageId)
  } catch {
    if (fallbackBotName) {
      await client
        .patchCardMessage?.(
          messageId,
          buildStatusCard({ statusText: 'Done', botName: fallbackBotName, canStop: false })
        )
        .catch(() => undefined)
    }
  }
}

/** Recalls earlier live and persisted status cards for `externalId` when a newer card takes over. */
export function recallSupersededStatusCards(params: {
  queue: ActiveLarkTurnUi[]
  stateStore: LarkStateStore
  client: LarkRestClient
  appId: string
  externalId: string
  botName: string
  keepMessageId?: string
}): string[] {
  const { queue, stateStore, client, appId, externalId, botName, keepMessageId } = params
  for (const prev of queue) {
    if (prev.statusMessageId && prev.statusMessageId !== keepMessageId) {
      const oldId = prev.statusMessageId
      prev.statusMessageId = undefined
      stateStore.removePendingStatusCard(appId, oldId)
      void closeLarkStatusCard(client, oldId, prev.botName)
    }
  }
  const recalledPersistedDeliveryIds: string[] = []
  for (const persisted of stateStore.listPendingStatusCards(appId, externalId)) {
    if (persisted.messageId !== keepMessageId) {
      recalledPersistedDeliveryIds.push(...persisted.deliveryIds)
      stateStore.removePendingStatusCard(appId, persisted.messageId)
      void closeLarkStatusCard(client, persisted.messageId, botName)
    }
  }
  return recalledPersistedDeliveryIds
}

export async function releaseTurnSlot(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  turn: ActiveLarkTurnUi,
  mergeIntoRunning: boolean,
  options: {
    stateStore?: LarkStateStore
    recalledPersistedDeliveryIds?: readonly string[]
  } = {}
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
      options.stateStore?.upsertPendingStatusCard({
        appId: running.appId,
        externalId,
        messageId: running.statusMessageId,
        deliveryIds: running.deliveryIds,
        createdAt: running.startedAt
      })
    }
    return
  }
  // Steered into a turn resumed from before restart (no in-memory slot): keep the card until its answer drains.
  if (mergeIntoRunning && turn.statusMessageId && options.stateStore) {
    turn.deliveryIds = [
      ...new Set([...(options.recalledPersistedDeliveryIds ?? []), ...turn.deliveryIds])
    ]
    options.stateStore.upsertPendingStatusCard({
      appId: turn.appId,
      externalId,
      messageId: turn.statusMessageId,
      deliveryIds: turn.deliveryIds,
      createdAt: turn.startedAt
    })
    if (queue && queue.length === 0) {
      turns.delete(externalId)
    }
    return
  }
  if (queue && queue.length === 0) {
    turns.delete(externalId)
  }
  if (turn.statusMessageId) {
    const cardId = turn.statusMessageId
    turn.statusMessageId = undefined
    options.stateStore?.removePendingStatusCard(turn.appId, cardId)
    await closeLarkStatusCard(client, cardId, turn.botName)
  }
}

/** Recalls only the answered turn's card (in-memory or persisted from before restart): once that turn
 *  has ended, the queue head is the next turn, whose card and Stop button must stay until its own answer arrives. */
export async function recallAnsweredTurnCards(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[],
  options: { stateStore?: LarkStateStore; botName?: string } = {}
): Promise<void> {
  const answered = new Set(deliveryIds)
  const closed = new Set<string>()
  // Copy the queue and clear each card before awaiting: a turn-ended can shift it meanwhile.
  for (const turn of Array.from(turns.get(externalId) ?? [])) {
    const cardId = turn.statusMessageId
    if (cardId && turn.deliveryIds.some((id) => answered.has(id))) {
      turn.statusMessageId = undefined
      closed.add(cardId)
      options.stateStore?.removePendingStatusCard(turn.appId, cardId)
      await closeLarkStatusCard(client, cardId, turn.botName)
    }
  }
  const parsed = options.stateStore ? parseLarkConversationExternalId(externalId) : null
  if (!parsed || !options.stateStore) {
    return
  }
  for (const card of options.stateStore.listPendingStatusCards(parsed.appId, externalId)) {
    if (!closed.has(card.messageId) && card.deliveryIds.some((id) => answered.has(id))) {
      options.stateStore.removePendingStatusCard(card.appId, card.messageId)
      await closeLarkStatusCard(client, card.messageId, options.botName)
    }
  }
}

/** Closes pre-restart persisted status cards whose deliveries are no longer owed in the reply journal. */
export async function sweepOrphanLarkStatusCards(params: {
  turns: Map<string, ActiveLarkTurnUi[]>
  persistedLastPatchedAt: Map<string, number>
  stateStore: LarkStateStore
  journal: ConnectorReplyJournal
  client: LarkRestClient
  appId: string
  botName: string
}): Promise<void> {
  const { turns, persistedLastPatchedAt, stateStore, journal, client, appId, botName } = params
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
      stateStore.removePendingStatusCard(appId, card.messageId)
      persistedLastPatchedAt.delete(card.externalId)
      await closeLarkStatusCard(client, card.messageId, botName)
    }
  }
}

/** Patches the active status card (in-memory or persisted from before restart) subject to patch throttle. */
export async function patchLarkTurnActivityCard(params: {
  queue: ActiveLarkTurnUi[] | undefined
  persistedCards: readonly { messageId: string; createdAt: number }[]
  persistedLastPatchedAt: Map<string, number>
  client: LarkRestClient
  externalId: string
  statusText: string
  botName: string
  now: number
  patchThrottleMs: number
}): Promise<void> {
  const {
    queue,
    persistedCards,
    persistedLastPatchedAt,
    client,
    externalId,
    statusText,
    botName,
    now,
    patchThrottleMs
  } = params
  const cardTurn = queue?.at(-1)
  if (cardTurn) {
    if (!cardTurn.statusMessageId || now - cardTurn.lastPatchedAt < patchThrottleMs) {
      return
    }
    cardTurn.lastPatchedAt = now
    const card = buildStatusCard({
      statusText,
      botName: cardTurn.botName,
      canStop: true,
      stopValue: { action: 'stop', externalId }
    })
    await client.patchCardMessage(cardTurn.statusMessageId, card).catch(() => undefined)
    return
  }
  const persisted = persistedCards.at(-1)
  if (!persisted) {
    return
  }
  const lastPatchedAt = persistedLastPatchedAt.get(externalId) ?? persisted.createdAt
  if (now - lastPatchedAt < patchThrottleMs) {
    return
  }
  persistedLastPatchedAt.set(externalId, now)
  const card = buildStatusCard({
    statusText,
    botName,
    canStop: true,
    stopValue: { action: 'stop', externalId }
  })
  await client.patchCardMessage(persisted.messageId, card).catch(() => undefined)
}
