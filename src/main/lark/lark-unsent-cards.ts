// Cards whose post Lark hasn't answered: kept on disk under their request id until Lark names them.
import { randomUUID } from 'node:crypto'
import { buildLiveActivityCard, liveActivityRenderState } from './lark-activity-patch'
import {
  deliverLarkMessage,
  resolveLarkDeliveryTarget,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildSettledStatusCard, type LarkCard2 } from './lark-cards'
import { isLarkQuotaExceededError, isLarkTransientError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingStatusCard, LarkStateStore } from './lark-state-store'
import type { LarkTurnSlot } from './lark-status-cards'

// Lark shows one message per request id for an hour; past that a repeat would show a second card.
const SAME_REQUEST_MS = 55 * 60_000

const isRequestOver = (card: LarkPendingStatusCard): boolean =>
  Boolean(card.unsent) && Date.now() - card.createdAt > SAME_REQUEST_MS

/** The card on record that stands for one of these requests and can still be found. */
export const keptCardOf = (
  stateStore: LarkStateStore,
  appId: string,
  externalId: string,
  ids: readonly string[]
) =>
  stateStore
    .listPendingStatusCards(appId, externalId)
    .filter((c) => !c.patchedAnswerDeliveryId && !isRequestOver(c))
    .find((c) => c.deliveryIds.some((id) => ids.includes(id)))

/** Posts a card kept under its request id: its message id, or null when Lark refused it. Throws,
 *  and keeps the card, while Lark's answer isn't known. */
async function sendKeptCard(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  card: LarkPendingStatusCard,
  target: LarkDeliveryTarget,
  content: LarkCard2,
  replyInThreadDisabled?: Set<string>
): Promise<string | null> {
  const { appId, messageId: uuid } = card
  const repeated = Boolean(stateStore.getPendingStatusCard(appId, uuid))
  stateStore.upsertPendingStatusCard(card)
  try {
    await stateStore.flush()
    const options = { replyInThreadDisabled, uuid }
    const { messageId } = await deliverLarkMessage(client, target, 'interactive', content, options)
    const { unsent: _, ...sent } = stateStore.getPendingStatusCard(appId, uuid) ?? card
    // Gone when the account signed out meanwhile.
    if (stateStore.removePendingStatusCard(appId, uuid)) {
      stateStore.upsertPendingStatusCard({ ...sent, messageId })
    }
    return messageId
  } catch (error) {
    // Over quota Lark posts nothing, so a first try leaves no card to find again later.
    if (isLarkTransientError(error) && (repeated || !isLarkQuotaExceededError(error))) {
      throw error
    }
    stateStore.removePendingStatusCard(appId, uuid)
    return null
  }
}

/** The turn's card: the one on record, else one posted now; undefined while Lark names none. */
export async function postTurnCard(
  client: LarkRestClient | null,
  stateStore: LarkStateStore,
  { accountId: appId, externalId, deliveryIds, startedAt: createdAt, turnId, meta }: LarkTurnSlot,
  noThreads: Set<string>
): Promise<string | undefined> {
  const kept = keptCardOf(stateStore, appId, externalId, deliveryIds)
  if (!client || (kept && !kept.unsent)) {
    return kept?.unsent ? undefined : kept?.messageId
  }
  const fresh = { appId, externalId, messageId: randomUUID(), createdAt, unsent: true }
  const card = { ...(kept ?? fresh), deliveryIds: [...deliveryIds] }
  const { statusText, key } = liveActivityRenderState(meta)
  const content = buildLiveActivityCard(meta, externalId, statusText, turnId)
  const post = sendKeptCard(client, stateStore, card, meta, content, noThreads)
  const messageId = await post.catch(() => null)
  meta.lastPatchedKey = messageId && !kept ? key : undefined
  return messageId ?? undefined
}

/** A kept card's message id, asked of Lark by repeating its request when it isn't known. */
export async function findKeptCard(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  card: LarkPendingStatusCard
): Promise<string | null> {
  if (!card.unsent) {
    return card.messageId
  }
  const { appId, externalId, deliveryIds } = card
  const target = resolveLarkDeliveryTarget(stateStore, () => '', appId, externalId, deliveryIds)
  if (!target || isRequestOver(card)) {
    stateStore.removePendingStatusCard(appId, card.messageId)
    return null
  }
  return sendKeptCard(client, stateStore, card, target, buildSettledStatusCard({ kind: 'done' }))
}
