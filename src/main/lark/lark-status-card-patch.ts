import { appendSingleCardResults } from './lark-single-card-results'
// In-place Card JSON 2.0 patching, activity-patch serialization, and recall fallback for status cards.
import { isSingleCardStatus } from './lark-single-card-scope'
import { makeCard } from './lark-progress-cards'
import type { LarkCard2 } from './lark-cards'
import { isLarkQuotaExceededError, isLarkTransientError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import { pairKey, type LarkPendingStatusCard } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'

// Coordinate DELETE and final PATCH ownership per card across concurrent inbound, activity, and drain paths.
const recallsInFlight = new WeakMap<LarkStateStore, Set<string>>()
const updatesInFlight = new WeakMap<LarkStateStore, Map<string, number>>()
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

export type LarkLivePatchOutcome = 'sent' | 'rejected' | 'skipped'

/** Serializes intermediate activity patches per card so a final answer patch can wait for them. */
export async function patchLiveStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  card: LarkCard2
): Promise<LarkLivePatchOutcome> {
  let active = activityPatchesInFlight.get(stateStore)
  if (!active) {
    active = new Map<string, Promise<void>>()
    activityPatchesInFlight.set(stateStore, active)
  }
  const key = pairKey(appId, messageId)
  const prev = active.get(key)
  let outcome: LarkLivePatchOutcome = 'skipped'
  const run = (prev ? prev.then(() => undefined) : Promise.resolve()).then(async () => {
    if (
      !stateStore.hasPendingStatusCard(appId, messageId) ||
      isStatusCardUpdating(stateStore, appId, messageId)
    ) {
      return
    }
    const current = stateStore.getPendingStatusCard(appId, messageId)
    if (current?.singleCardReplies?.length) {
      appendSingleCardResults(card, current)
    }
    outcome = await client.patchCardMessage(messageId, card).then(
      () => 'sent' as const,
      () => 'rejected' as const
    )
  })
  active.set(key, run)
  try {
    await run
    return outcome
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

type CardPatchState = {
  singleCardStatus?: string
  patchedAnswerDeliveryId?: string
  patchConfirmed?: boolean
  patchFolded?: boolean
}

function writeCardPatchStateInMemory(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  patch: CardPatchState
): boolean {
  const existing = findPendingCard(stateStore, appId, messageId)
  if (!existing) {
    return false
  }
  const { patchedAnswerDeliveryId: _p, patchConfirmed: _c, patchFolded: _f, ...base } = existing
  stateStore.upsertPendingStatusCard({ ...base, ...patch })
  return true
}

async function setCardPatchState(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  patch: CardPatchState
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
  options: {
    answerDeliveryId?: string
    singleCardStatus?: string
    folded?: boolean
    partial?: { id: string; ids: string[]; text: string }
    releaseClaim?: () => void
  } = {}
): Promise<boolean> {
  const { answerDeliveryId, folded, releaseClaim } = options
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
      if (answerDeliveryId && !options.partial) {
        await setCardPatchState(stateStore, appId, messageId, {
          patchedAnswerDeliveryId: answerDeliveryId,
          patchConfirmed: false,
          ...(folded ? { patchFolded: true } : {})
        })
      }
    }
    await client.patchCardMessage(messageId, card)
    patchSucceeded = true
    if (stateStore) {
      if (options.partial) {
        const current = stateStore.getPendingStatusCard(appId, messageId)!
        stateStore.upsertPendingStatusCard({
          ...current,
          singleCardReplies: [...(current.singleCardReplies ?? []), options.partial]
        })
        await stateStore.flush({ throwOnError: true })
      } else if (answerDeliveryId) {
        await setCardPatchState(stateStore, appId, messageId, {
          patchedAnswerDeliveryId: answerDeliveryId,
          patchConfirmed: true,
          ...(options.singleCardStatus ? { singleCardStatus: options.singleCardStatus } : {}),
          ...(folded ? { patchFolded: true } : {})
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
    if (stateStore?.getPendingStatusCard(appId, messageId)?.singleCard) {
      // 普通永久拒绝会被发件箱确认，单卡失败必须保留原记录。
      if (isLarkQuotaExceededError(error)) {
        throw error
      }
      if (answerDeliveryId) {
        throw new Error('Single-card edit was not confirmed')
      }
      return false
    }
    if (stateStore && answerDeliveryId) {
      writeCardPatchStateInMemory(stateStore, appId, messageId, {})
      await stateStore.flush()
    }
    if (isLarkQuotaExceededError(error)) {
      throw error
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
  if (
    inFlight.has(key) ||
    isStatusCardUpdating(stateStore, appId, messageId) ||
    !existing ||
    existing.patchedAnswerDeliveryId
  ) {
    return
  }
  // 无公开答案的结束事件也在原卡收尾，不撤回或推断任务成功。
  if (existing.singleCard) {
    if (!isSingleCardStatus(stateStore, existing)) {
      return
    }
    const result = makeCard([])
    appendSingleCardResults(result, existing, 'Turn ended without a public result.')
    await updateOrRecallStatusCard(client, stateStore, appId, messageId, result)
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
