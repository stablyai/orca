// In-place Card JSON 2.0 patching, activity-patch serialization, and recall fallback for status cards.
import { buildNoteCard, type LarkCard2 } from './lark-cards'
import { isLarkTransientError, LarkApiError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import { pairKey, type LarkPendingStatusCard } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'

// Coordinate DELETE and final PATCH ownership per card across concurrent inbound, activity, and drain paths.
const recallsInFlight = new WeakMap<LarkStateStore, Map<string, Promise<boolean>>>()
const updatesInFlight = new WeakMap<LarkStateStore, Map<string, number>>()
const activityPatchesInFlight = new WeakMap<LarkStateStore, Map<string, Promise<void>>>()

const isAlreadyRecalledError = (error: unknown): boolean =>
  error instanceof LarkApiError && (error.code === 230011 || error.httpStatus === 404)

const recallMapFor = (store: LarkStateStore): Map<string, Promise<boolean>> => {
  const existing = recallsInFlight.get(store)
  if (existing) {
    return existing
  }
  const map = new Map<string, Promise<boolean>>()
  recallsInFlight.set(store, map)
  return map
}

export function isStatusCardRecalling(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): boolean {
  return recallsInFlight.get(stateStore)?.has(pairKey(appId, messageId)) ?? false
}

export function isStatusCardUpdating(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): boolean {
  return (updatesInFlight.get(stateStore)?.get(pairKey(appId, messageId)) ?? 0) > 0
}

/** Acquires refcounted final-update ownership for a card so concurrent recalls cannot delete it. */
export function acquireStatusCardUpdate(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): () => void {
  let counts = updatesInFlight.get(stateStore)
  if (!counts) {
    counts = new Map<string, number>()
    updatesInFlight.set(stateStore, counts)
  }
  const key = pairKey(appId, messageId)
  counts.set(key, (counts.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const next = (counts.get(key) ?? 1) - 1
    if (next <= 0) {
      counts.delete(key)
    } else {
      counts.set(key, next)
    }
  }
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
      isStatusCardUpdating(stateStore, appId, messageId)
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

function writeCardPatchStateInMemory(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  patch: { patchedAnswerDeliveryId?: string; patchConfirmed?: boolean }
): boolean {
  const existing = findPendingCard(stateStore, appId, messageId)
  if (!existing) {
    return false
  }
  const { patchedAnswerDeliveryId: _p, patchConfirmed: _c, ...base } = existing
  stateStore.upsertPendingStatusCard({ ...base, ...patch })
  return true
}

async function setCardPatchState(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  patch: { patchedAnswerDeliveryId?: string; patchConfirmed?: boolean }
): Promise<void> {
  if (!writeCardPatchStateInMemory(stateStore, appId, messageId, patch)) {
    return
  }
  await stateStore.flush({ throwOnError: true })
}

/** Updates a pending status card in place; on failure recalls it and returns false for new-card fallback. */
export async function updateOrRecallStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore | undefined,
  appId: string,
  messageId: string,
  card: LarkCard2,
  options: { answerDeliveryId?: string; releaseClaim?: () => void } = {}
): Promise<boolean> {
  const { answerDeliveryId, releaseClaim } = options
  const key = pairKey(appId, messageId)
  if (
    stateStore &&
    (isStatusCardRecalling(stateStore, appId, messageId) ||
      !stateStore.hasPendingStatusCard(appId, messageId))
  ) {
    return false
  }
  const releaseOwn = stateStore ? acquireStatusCardUpdate(stateStore, appId, messageId) : undefined
  let patchSucceeded = false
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
    patchSucceeded = true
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
    if (patchSucceeded) {
      // Card already holds the answer: keep patchConfirmed in memory, never recall, and fail so the outbox retries durability.
      console.warn('[lark-bridge] failed to persist patched status card state; will retry', {
        appId,
        messageId,
        error
      })
      throw error
    }
    if (stateStore && answerDeliveryId) {
      writeCardPatchStateInMemory(stateStore, appId, messageId, {})
      await stateStore.flush()
    }
    console.warn('[lark-bridge] status card update failed; falling back to recall and new card', {
      appId,
      messageId,
      error
    })
  } finally {
    releaseOwn?.()
  }
  releaseClaim?.()
  await deletePendingStatusCard(client, stateStore, appId, messageId)
  return false
}

/** Leave transient failures for the next orphan sweep; on permanent delete refusal, strip Stop in place. */
export async function deletePendingStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore | undefined,
  appId: string,
  messageId: string
): Promise<boolean> {
  if (!stateStore) {
    return client.deleteMessage(messageId).then(
      () => true,
      () => false
    )
  }
  const inFlight = recallMapFor(stateStore)
  const key = pairKey(appId, messageId)
  const running = inFlight.get(key)
  if (running) {
    return running
  }
  const canRecall = () => {
    const existing = findPendingCard(stateStore, appId, messageId)
    return Boolean(
      existing &&
      !existing.patchedAnswerDeliveryId &&
      !isStatusCardUpdating(stateStore, appId, messageId)
    )
  }
  if (!canRecall()) {
    return true
  }
  const run = (async (): Promise<boolean> => {
    try {
      await activityPatchesInFlight.get(stateStore)?.get(key)
      if (!canRecall()) {
        return true
      }
      await client.deleteMessage(messageId)
    } catch (error) {
      if (isLarkTransientError(error)) {
        return false
      }
      if (!isAlreadyRecalledError(error)) {
        const patched = await client.patchCardMessage(messageId, buildNoteCard('Superseded.')).then(
          () => true,
          (patchErr) => !isLarkTransientError(patchErr)
        )
        if (!patched) {
          return false
        }
      }
    }
    stateStore.removePendingStatusCard(appId, messageId)
    return true
  })().finally(() => {
    if (inFlight.get(key) === run) {
      inFlight.delete(key)
    }
  })
  inFlight.set(key, run)
  return run
}
