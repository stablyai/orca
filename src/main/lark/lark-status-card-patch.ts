// In-place Card JSON 2.0 patching, activity-patch serialization, and recall fallback for status cards.
import { deliverLarkAnswer, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import type { LarkCard2 } from './lark-cards'
import { isLarkTransientError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import { pairKey, type LarkPendingStatusCard } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'

// Only one DELETE or final PATCH per card when turn end and outbox drain race, even if the client reconnects.
const recallsInFlight = new WeakMap<LarkStateStore, Set<string>>()
const updatesInFlight = new WeakMap<LarkStateStore, Set<string>>()
const activityPatchesInFlight = new WeakMap<LarkStateStore, Map<string, Promise<void>>>()

function cardSetFor(
  map: WeakMap<LarkStateStore, Set<string>>,
  stateStore: LarkStateStore
): Set<string> {
  let set = map.get(stateStore)
  if (!set) {
    set = new Set<string>()
    map.set(stateStore, set)
  }
  return set
}

export function isStatusCardUpdating(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): boolean {
  return updatesInFlight.get(stateStore)?.has(pairKey(appId, messageId)) ?? false
}

/** Serializes intermediate activity patches per card so a final answer patch can wait for them. */
export async function patchLiveStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  card: LarkCard2
): Promise<void> {
  let active = activityPatchesInFlight.get(stateStore)
  if (!active) {
    active = new Map<string, Promise<void>>()
    activityPatchesInFlight.set(stateStore, active)
  }
  const key = pairKey(appId, messageId)
  const prev = active.get(key)
  const run = (prev ? prev.then(() => undefined) : Promise.resolve()).then(async () => {
    if (
      !stateStore.hasPendingStatusCard(appId, messageId) ||
      updatesInFlight.get(stateStore)?.has(key)
    ) {
      return
    }
    await client.patchCardMessage(messageId, card).catch(() => undefined)
  })
  active.set(key, run)
  try {
    await run
  } finally {
    if (active.get(key) === run) {
      active.delete(key)
    }
  }
}

function findPendingCard(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): LarkPendingStatusCard | undefined {
  return stateStore.listPendingStatusCards(appId).find((card) => card.messageId === messageId)
}

async function setCardPatchState(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  patch: { patchedAnswerDeliveryId?: string; patchConfirmed?: boolean }
): Promise<void> {
  const existing = findPendingCard(stateStore, appId, messageId)
  if (!existing) {
    return
  }
  const { patchedAnswerDeliveryId: _p, patchConfirmed: _c, ...base } = existing
  stateStore.upsertPendingStatusCard({ ...base, ...patch })
  await stateStore.flush()
}

/** Updates a pending status card in place; on failure recalls it and returns false for new-card fallback. */
export async function updateOrRecallStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore | undefined,
  appId: string,
  messageId: string,
  card: LarkCard2,
  answerDeliveryId?: string
): Promise<boolean> {
  const key = pairKey(appId, messageId)
  if (
    stateStore &&
    (recallsInFlight.get(stateStore)?.has(key) ||
      !stateStore.hasPendingStatusCard(appId, messageId))
  ) {
    return false
  }
  const activeUpdates = stateStore ? cardSetFor(updatesInFlight, stateStore) : undefined
  activeUpdates?.add(key)
  try {
    if (stateStore) {
      await activityPatchesInFlight.get(stateStore)?.get(key)
      if (answerDeliveryId) {
        await setCardPatchState(stateStore, appId, messageId, {
          patchedAnswerDeliveryId: answerDeliveryId,
          patchConfirmed: false
        })
      }
    }
    await client.patchCardMessage(messageId, card)
    if (stateStore) {
      if (answerDeliveryId) {
        await setCardPatchState(stateStore, appId, messageId, {
          patchedAnswerDeliveryId: answerDeliveryId,
          patchConfirmed: true
        })
      } else {
        stateStore.removePendingStatusCard(appId, messageId)
      }
    }
    return true
  } catch (error) {
    if (stateStore && answerDeliveryId) {
      await setCardPatchState(stateStore, appId, messageId, {})
    }
    console.warn('[lark-bridge] status card update failed; falling back to recall and new card', {
      appId,
      messageId,
      error
    })
  } finally {
    activeUpdates?.delete(key)
  }
  await deletePendingStatusCard(client, stateStore, appId, messageId)
  return false
}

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
  const inFlight = cardSetFor(recallsInFlight, stateStore)
  const key = pairKey(appId, messageId)
  const existing = findPendingCard(stateStore, appId, messageId)
  if (inFlight.has(key) || !existing || existing.patchConfirmed) {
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

/** Settles a turn-ended status card: outbox turns drain/sweep, direct turns patch in place or recall. */
export async function settleTurnEndStatusCard(params: {
  client: LarkRestClient
  stateStore: LarkStateStore
  turn: ActiveLarkTurnUi
  stateOnly: boolean
  markdown: string | undefined
  nowMs: number
  replyInThreadDisabled: Set<string>
  drainOutbox?: () => void
}): Promise<void> {
  const {
    client,
    stateStore,
    turn,
    stateOnly,
    markdown,
    nowMs,
    replyInThreadDisabled,
    drainOutbox
  } = params
  if (stateOnly) {
    if (turn.statusMessageId) {
      if (drainOutbox) {
        drainOutbox()
      } else {
        const cardId = turn.statusMessageId
        turn.statusMessageId = undefined
        await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
      }
    }
    return
  }
  const cardId = turn.statusMessageId
  turn.statusMessageId = undefined
  if (!markdown) {
    if (cardId) {
      await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
    }
    return
  }
  const tookSec = Math.max(1, Math.round((nowMs - turn.startedAt) / 1_000))
  await deliverLarkAnswer(client, turn, markdown, `${turn.botName} · Took ${tookSec}s`, {
    replyInThreadDisabled,
    ...(cardId
      ? {
          updateStatusCard: (card) =>
            updateOrRecallStatusCard(client, stateStore, turn.appId, cardId, card)
        }
      : {})
  }).catch((error: unknown) => console.warn('[lark-bridge] direct turn-end delivery failed', error))
}
