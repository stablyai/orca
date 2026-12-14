// In-place Card JSON 2.0 patching, activity-patch serialization, and recall fallback for status cards.
import type { LarkCard2 } from './lark-cards'
import { isLarkTransientError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import { pairKey } from './lark-state-codec'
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

/** Updates a pending status card in place; on failure recalls it and returns false for new-card fallback. */
export async function updateOrRecallStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore | undefined,
  appId: string,
  messageId: string,
  card: LarkCard2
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
    }
    await client.patchCardMessage(messageId, card)
    stateStore?.removePendingStatusCard(appId, messageId)
    return true
  } catch (error) {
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
