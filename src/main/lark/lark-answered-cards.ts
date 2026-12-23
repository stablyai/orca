// Finds the Feishu/Lark cards an answer closes, and hands them to the reply drainer in line.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling
} from './lark-status-card-patch'
import type { ClaimedLarkStatusCard, LarkTurnUi } from './lark-status-cards'

type CollectedStatusCard = Omit<ClaimedLarkStatusCard, 'release'> & { appId: string }

function collectAnswered(
  turnUi: LarkTurnUi,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore,
  answerId?: string
): CollectedStatusCard[] {
  const answered = new Set(deliveryIds)
  const byId = new Map<string, CollectedStatusCard>()
  const parsed = parseLarkConversationExternalId(externalId)
  // Handle live slots first so trimmed deliveryIds update stateStore synchronously before reading it.
  for (const s of Array.from(turnUi.turns.get(externalId) ?? [])) {
    const cardId = s.statusRef
    if (!cardId || !s.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    if (s.deliveryIds.some((id) => !answered.has(id) && !s.meta.unasked?.has(id))) {
      turnUi.trimSlotDeliveries(s, answered)
      s.turnId = s.meta.movedOn ? s.turnId : undefined
      s.meta.movedOn = false
      void turnUi.persist(s)
      continue
    }
    turnUi.shiftTurn(externalId, s)
    s.statusRef = undefined
    byId.set(cardId, {
      appId: parsed?.appId ?? s.accountId,
      messageId: cardId,
      alreadyPatched: false,
      createdAt: s.startedAt
    })
  }
  if (parsed && stateStore) {
    for (const card of stateStore.listPendingStatusCards(parsed.appId, externalId)) {
      if (!card.deliveryIds.some((id) => answered.has(id))) {
        continue
      }
      const remaining = card.deliveryIds.filter((id) => !answered.has(id))
      if (remaining.length > 0) {
        stateStore.upsertPendingStatusCard({ ...card, deliveryIds: remaining })
        continue
      }
      if (card.patchedAnswerDeliveryId && card.patchedAnswerDeliveryId !== answerId) {
        byId.delete(card.messageId)
        continue
      }
      const confirmedMatch = Boolean(
        card.patchConfirmed && answerId && card.patchedAnswerDeliveryId === answerId
      )
      const alreadyFolded = confirmedMatch && Boolean(card.patchFolded)
      byId.set(card.messageId, {
        appId: card.appId,
        messageId: card.messageId,
        alreadyPatched: confirmedMatch && !alreadyFolded,
        ...(alreadyFolded ? { alreadyFolded: true } : {}),
        createdAt: card.createdAt
      })
    }
  }
  return [...byId.values()]
}

/** Learns the id of an answered turn's card when Lark's word on posting it was lost. */
async function findLostCards(turnUi: LarkTurnUi, externalId: string, ids: readonly string[]) {
  for (const slot of turnUi.turns.get(externalId) ?? []) {
    if (slot.meta.requestId && slot.meta.lost && slot.deliveryIds.some((id) => ids.includes(id))) {
      await turnUi.post(slot)
    }
  }
}

export async function recallAnsweredTurnCards(
  turnUi: LarkTurnUi,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore
): Promise<void> {
  for (const c of collectAnswered(turnUi, externalId, deliveryIds, stateStore)) {
    await deletePendingStatusCard(client, stateStore, c.appId, c.messageId)
  }
}

export function bindStatusCardDrainerCallbacks(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  inOrder: <T>(externalId: string, work: () => Promise<T>) => Promise<T>
) {
  const claim = async (
    client: LarkRestClient,
    extId: string,
    ids: readonly string[],
    answerId: string
  ): Promise<ClaimedLarkStatusCard | undefined> => {
    await findLostCards(turnUi, extId, ids)
    const cards = collectAnswered(turnUi, extId, ids, stateStore, answerId).filter(
      (c) => !isStatusCardRecalling(stateStore, c.appId, c.messageId)
    )
    const primary = cards.findLast((c) => c.alreadyPatched || c.alreadyFolded) ?? cards.at(-1)
    if (!primary) {
      return undefined
    }
    const release = acquireStatusCardUpdate(stateStore, primary.appId, primary.messageId)
    for (const s of cards) {
      if (s.messageId !== primary.messageId) {
        await deletePendingStatusCard(client, stateStore, s.appId, s.messageId)
      }
    }
    const { appId: _appId, ...claimed } = primary
    return { ...claimed, release }
  }
  return {
    claimStatusCard: (...args: Parameters<typeof claim>) => inOrder(args[1], () => claim(...args)),
    recallStatusCard: (client: LarkRestClient, extId: string, ids: readonly string[]) =>
      inOrder(extId, async () => {
        await findLostCards(turnUi, extId, ids)
        await recallAnsweredTurnCards(turnUi, client, extId, ids, stateStore)
      }),
    sweepOrphanStatusCards: (journal: ConnectorReplyJournal, _c: LarkRestClient, appId: string) =>
      turnUi.sweepOrphans(appId, journal, larkReplyAccount(appId))
  }
}
