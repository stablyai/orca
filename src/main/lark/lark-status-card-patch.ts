import { acquireStatusCardUpdate, isStatusCardUpdating } from './lark-status-card-ownership'
export { acquireStatusCardUpdate, isStatusCardUpdating }
import { runSerializedByKey } from './lark-topic-turn'
import { appendSingleCardResults } from './lark-single-card-results'
// In-place Card JSON 2.0 patching, activity-patch serialization, and recall fallback for status cards.
import { isSingleCardStatus } from './lark-single-card-scope'
import { makeCard } from './lark-progress-cards'
import type { LarkCard2 } from './lark-cards'
import { isLarkQuotaExceededError, isLarkTransientError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import { pairKey, hasPendingHandoff } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'

// Coordinate DELETE and final PATCH ownership per card across concurrent inbound, activity, and drain paths.
const recallsInFlight = new WeakMap<LarkStateStore, Set<string>>()

const cardWrites = new WeakMap<LarkStateStore, Map<string, Promise<void>>>()

export function isStatusCardRecalling(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): boolean {
  return recallsInFlight.get(stateStore)?.has(pairKey(appId, messageId)) ?? false
}

export type LarkLivePatchOutcome = 'sent' | 'rejected' | 'skipped'

/** Serializes intermediate activity patches per card so a final answer patch can wait for them. */
export async function patchLiveStatusCard(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  card: LarkCard2,
  hasPrompt?: () => boolean
): Promise<LarkLivePatchOutcome> {
  let outcome: LarkLivePatchOutcome = 'skipped'
  await queueCardWrite(stateStore, appId, messageId, async () => {
    if (
      hasPrompt?.() ||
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
  return outcome
}

// 同一卡的进度、交接与回复均在前一次编辑完成后读取状态。
export function queueCardWrite(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string,
  write: () => Promise<void>
) {
  let active = cardWrites.get(stateStore)
  if (!active) {
    active = new Map<string, Promise<void>>()
    cardWrites.set(stateStore, active)
  }
  return runSerializedByKey(active, pairKey(appId, messageId), write)
}

type CardPatchState = {
  singleCardRoot?: string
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
  const existing = stateStore.getPendingStatusCard(appId, messageId)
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
    if (patch.singleCardRoot) {
      throw new Error('Lost handoff card')
    }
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
    pendingFinal?: string
    pendingFinalAnswered?: boolean
    answerDeliveryId?: string
    singleCardStatus?: string
    singleCardRoot?: string
    folded?: boolean
    partial?: { id: string; ids: string[]; text: string; root?: string; answered?: boolean }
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
      if (!stateStore.getPendingStatusCard(appId, messageId)?.singleCard) {
        await cardWrites.get(stateStore)?.get(key)
      }
      // 直接完成没有发件箱。先保存共享卡上的这份答案，后续编辑也能一起带上。
      const { partial, pendingFinal } = options
      if (pendingFinal !== undefined || (partial && !answerDeliveryId)) {
        const current = stateStore.getPendingStatusCard(appId, messageId)
        if (!current) {
          throw new Error('Missing original card')
        }
        if (partial) {
          current.singleCardReplies = [
            ...(current.singleCardReplies ?? []).filter((r) => r.id !== partial.id),
            { ...partial, pending: true }
          ]
        } else {
          current.pendingFinal = pendingFinal
          current.pendingFinalAnswered = options.pendingFinalAnswered
        }
        stateStore.upsertPendingStatusCard(current)
        await stateStore.flush({ throwOnError: true })
      }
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
        const current = stateStore.getPendingStatusCard(appId, messageId)
        if (!current) {
          throw new Error('Lost partial reply card')
        }
        current.singleCardReplies = [
          ...(current.singleCardReplies ?? []).filter((r) => r.id !== options.partial?.id),
          options.partial
        ]
        stateStore.upsertPendingStatusCard(current)
        await stateStore.flush({ throwOnError: true })
      } else if (answerDeliveryId) {
        await setCardPatchState(stateStore, appId, messageId, {
          patchedAnswerDeliveryId: answerDeliveryId,
          patchConfirmed: true,
          ...(options.singleCardRoot ? { singleCardRoot: options.singleCardRoot } : {}),
          ...(options.singleCardStatus ? { singleCardStatus: options.singleCardStatus } : {}),
          ...(folded ? { patchFolded: true } : {})
        })
      } else {
        const current = stateStore.getPendingStatusCard(appId, messageId)
        if (current && hasPendingHandoff(current)) {
          stateStore.upsertPendingStatusCard({
            ...current,
            pendingFinal: undefined,
            pendingFinalAnswered: undefined,
            patchConfirmed: true,
            singleCardStatus: options.singleCardStatus
          })
          await stateStore.flush({ throwOnError: true })
        } else {
          stateStore.removePendingStatusCard(appId, messageId)
        }
      }
    }
    return true
  } catch (error) {
    if (patchSucceeded) {
      if (stateStore && options.partial && !answerDeliveryId) {
        const latest = stateStore.getPendingStatusCard(appId, messageId)
        const reply = latest?.singleCardReplies?.find((r) => r.id === options.partial?.id)
        if (latest && reply) {
          reply.pending = true
          stateStore.upsertPendingStatusCard(latest)
        }
      }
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
  let inFlight = recallsInFlight.get(stateStore)
  if (!inFlight) {
    inFlight = new Set<string>()
    recallsInFlight.set(stateStore, inFlight)
  }
  const key = pairKey(appId, messageId)
  const existing = stateStore.getPendingStatusCard(appId, messageId)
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
    await queueCardWrite(stateStore, appId, messageId, async () => {
      const current = stateStore.getPendingStatusCard(appId, messageId)
      if (!current || current.patchedAnswerDeliveryId) {
        return
      }
      const result = makeCard([])
      // 静默结束时保留已交付内容，不把内部状态写进群卡。
      const singleCardStatus = current.singleCardReplies?.length
        ? ''
        : current.singleCardStatus || '已收到消息，暂时未能生成回复。'
      appendSingleCardResults(result, current, singleCardStatus)
      const delivered = await updateOrRecallStatusCard(
        client,
        stateStore,
        appId,
        messageId,
        result,
        {
          singleCardStatus
        }
      )
      if (!delivered) {
        throw new Error('Single-card settlement was not delivered')
      }
    })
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
