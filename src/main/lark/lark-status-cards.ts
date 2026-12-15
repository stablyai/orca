// Lifecycle helpers for Lark Thinking/Stop status cards across live turns and process restarts.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { deliverLarkMessage, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling,
  isStatusCardUpdating,
  patchLiveStatusCard,
  settleTurnEndStatusCard,
  updateOrRecallStatusCard
} from './lark-status-card-patch'

export {
  deletePendingStatusCard,
  patchLiveStatusCard,
  settleTurnEndStatusCard,
  updateOrRecallStatusCard
}

export type ClaimedLarkStatusCard = {
  messageId: string
  alreadyPatched: boolean
  release: () => void
}

/** Posts a Thinking/Stop card if absent, recalls superseded cards, and persists the active card. */
export async function activateTurnStatusCard(params: {
  turns: Map<string, ActiveLarkTurnUi[]>
  turn: ActiveLarkTurnUi
  externalId: string
  stateStore: LarkStateStore
  client: LarkRestClient
  replyInThreadDisabled: Set<string>
}): Promise<void> {
  const { turns, turn, externalId, stateStore, client, replyInThreadDisabled } = params
  if (!turn.statusMessageId) {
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
      if (
        persisted.messageId !== turn.statusMessageId &&
        !persisted.patchedAnswerDeliveryId &&
        !isStatusCardUpdating(stateStore, turn.appId, persisted.messageId)
      ) {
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

function collectAnsweredTurnCards(
  turns: Map<string, ActiveLarkTurnUi[]>,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore,
  answerDeliveryId?: string
): { appId: string; messageId: string; alreadyPatched: boolean }[] {
  const answered = new Set(deliveryIds)
  const cards: { appId: string; messageId: string; alreadyPatched: boolean }[] = []
  const seen = new Set<string>()
  const parsed = stateStore ? parseLarkConversationExternalId(externalId) : null
  if (parsed && stateStore) {
    for (const card of stateStore.listPendingStatusCards(parsed.appId, externalId)) {
      if (
        card.deliveryIds.some((id) => answered.has(id)) &&
        (!card.patchedAnswerDeliveryId || card.patchedAnswerDeliveryId === answerDeliveryId)
      ) {
        seen.add(card.messageId)
        cards.push({
          appId: card.appId,
          messageId: card.messageId,
          alreadyPatched: Boolean(
            card.patchConfirmed &&
            answerDeliveryId &&
            card.patchedAnswerDeliveryId === answerDeliveryId
          )
        })
      }
    }
  }
  // Clear in-memory statusMessageId synchronously before any await so live activity or turn-ended won't race it.
  for (const turn of Array.from(turns.get(externalId) ?? [])) {
    const cardId = turn.statusMessageId
    if (cardId && turn.deliveryIds.some((id) => answered.has(id))) {
      turn.statusMessageId = undefined
      if (!seen.has(cardId)) {
        seen.add(cardId)
        cards.push({ appId: turn.appId, messageId: cardId, alreadyPatched: false })
      }
    }
  }
  return cards
}

/** Claims the newest status card for an answered turn to update in place, recalling any older duplicates. */
export async function claimAnsweredTurnStatusCard(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[],
  answerDeliveryId: string,
  stateStore?: LarkStateStore
): Promise<ClaimedLarkStatusCard | undefined> {
  const cards = collectAnsweredTurnCards(
    turns,
    externalId,
    deliveryIds,
    stateStore,
    answerDeliveryId
  ).filter((card) => !stateStore || !isStatusCardRecalling(stateStore, card.appId, card.messageId))
  if (cards.length === 0) {
    return undefined
  }
  const primary = cards.findLast((card) => card.alreadyPatched) ?? cards.at(-1)!
  const release = stateStore
    ? acquireStatusCardUpdate(stateStore, primary.appId, primary.messageId)
    : () => undefined
  for (const stale of cards) {
    if (stale.messageId !== primary.messageId) {
      await deletePendingStatusCard(client, stateStore, stale.appId, stale.messageId)
    }
  }
  return { messageId: primary.messageId, alreadyPatched: primary.alreadyPatched, release }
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
  for (const card of collectAnsweredTurnCards(turns, externalId, deliveryIds, stateStore)) {
    await deletePendingStatusCard(client, stateStore, card.appId, card.messageId)
  }
}

export function bindStatusCardDrainerCallbacks(
  turns: Map<string, ActiveLarkTurnUi[]>,
  stateStore: LarkStateStore
) {
  return {
    claimStatusCard: (
      client: LarkRestClient,
      externalId: string,
      deliveryIds: readonly string[],
      answerDeliveryId: string
    ) =>
      claimAnsweredTurnStatusCard(
        turns,
        client,
        externalId,
        deliveryIds,
        answerDeliveryId,
        stateStore
      ),
    recallStatusCard: (
      client: LarkRestClient,
      externalId: string,
      deliveryIds: readonly string[]
    ) => recallAnsweredTurnCards(turns, client, externalId, deliveryIds, stateStore),
    sweepOrphanStatusCards: (
      journal: ConnectorReplyJournal,
      client: LarkRestClient,
      appId: string
    ) => sweepOrphanLarkStatusCards(turns, stateStore, journal, client, appId)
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
  const candidates = persisted.filter(
    (card) =>
      !liveCardIds.has(card.messageId) && !isStatusCardUpdating(stateStore, appId, card.messageId)
  )
  if (candidates.length === 0) {
    return
  }
  const account = larkReplyAccount(appId)
  const keys = [...new Set(candidates.flatMap((card) => card.deliveryIds))].map((deliveryId) => ({
    account,
    deliveryId
  }))
  const rows = keys.length > 0 ? await journal.read(undefined, { keys }) : []
  const owedDeliveries = new Set(
    rows.filter((row) => row.account === account).map((row) => row.deliveryId)
  )
  for (const card of candidates) {
    if (card.deliveryIds.every((id) => !owedDeliveries.has(id))) {
      if (card.patchedAnswerDeliveryId) {
        stateStore.removePendingStatusCard(appId, card.messageId)
      } else {
        await deletePendingStatusCard(client, stateStore, appId, card.messageId)
      }
    }
  }
}
