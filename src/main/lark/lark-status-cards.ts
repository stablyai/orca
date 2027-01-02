// Lark adapter over shared LocalTurnUi: Working/Stop cards, OnIt ack reactions, in-place claim, and orphan sweep.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import { INITIAL_STATUS_KEY, clearTrailingPatchTimer } from './lark-activity-patch'
import type { ActiveLarkTurnUi, LarkDeliveryTarget } from './lark-bridge-delivery'
import { buildSettledStatusCard } from './lark-cards'
import { isLarkStreamConversation } from './lark-group-stream'
import type { LarkTurnActivityState } from './lark-turn-progress'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling,
  isStatusCardUpdating,
  updateOrRecallStatusCard
} from './lark-status-card-patch'
import { findKeptCard, postTurnCard } from './lark-unsent-cards'

export type LarkTurnContext = LarkDeliveryTarget &
  LarkTurnActivityState & { inboundMessageId: string }
export type LarkTurnSlot = ActiveTurnSlot<LarkTurnContext, string>
export type LarkTurnUi = LocalTurnUi<LarkTurnContext, string>
export type ClaimedLarkStatusCard = {
  messageId: string
  alreadyPatched: boolean
  alreadyFolded?: boolean
  createdAt?: number
  release: () => void
}

export const toActiveLarkTurnUi = (s: LarkTurnSlot): ActiveLarkTurnUi => ({
  ...s.meta,
  deliveryIds: s.deliveryIds,
  statusMessageId: s.statusRef,
  lastPatchedAt: s.lastUpdatedAt,
  startedAt: s.startedAt
})

export function createLarkTurnUi(p: {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  replyInThreadDisabled: Set<string>
  now: () => number
  patchThrottleMs: number
}): LarkTurnUi {
  const { stateStore, getClient, replyInThreadDisabled, now, patchThrottleMs } = p
  return new LocalTurnUi<LarkTurnContext, string>({
    now,
    activityThrottleMs: patchThrottleMs,
    onSlotStop: (s) => clearTrailingPatchTimer(s.meta),
    postStatus: (s) => postTurnCard(getClient(s.accountId), stateStore, s, replyInThreadDisabled),
    removeStatus: async (appId, id, meta) => {
      const card = stateStore.listPendingStatusCards(appId).find((c) => c.messageId === id)
      if (card?.patchedAnswerDeliveryId) {
        if (!isStatusCardUpdating(stateStore, appId, id)) {
          stateStore.removePendingStatusCard(appId, id)
        }
        return
      }
      const client = getClient(appId)
      if (client && card && isLarkStreamConversation(stateStore, card.externalId)) {
        // Taking it back would leave a line for the whole group.
        const shown = await findKeptCard(client, stateStore, card).catch(() => null)
        const settled = buildSettledStatusCard({ kind: 'done' })
        void (shown && (await updateOrRecallStatusCard(client, stateStore, appId, shown, settled)))
      } else if (client) {
        await deletePendingStatusCard(client, stateStore, appId, id)
      }
      // No slot of its own: the sweep, which tries again.
      if (!meta && stateStore.getPendingStatusCard(appId, id)?.unsent) {
        throw new Error('the status card may still be shown')
      }
    },
    persistStatus: (s, messageId) =>
      stateStore.upsertPendingStatusCard({
        appId: s.accountId,
        externalId: s.externalId,
        messageId,
        deliveryIds: [...s.deliveryIds],
        createdAt: stateStore.getPendingStatusCard(s.accountId, messageId)?.createdAt ?? s.startedAt
      }),
    listPersistedStatuses: (appId) =>
      stateStore
        .listPendingStatusCards(appId)
        .map((c) => ({ statusRef: c.messageId, deliveryIds: c.deliveryIds }))
  })
}

export function openLarkMessageTurn(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  externalId: string,
  statusMessageId?: string,
  replyToMessageId?: string
): Promise<LarkTurnSlot> {
  const { appId } = routed.app
  const { messageId } = routed.event
  return openLarkTurn(turnUi, stateStore, client, {
    accountId: appId,
    externalId,
    deliveryId: messageId,
    existingStatusRef: statusMessageId,
    meta: {
      appId,
      botName: routed.bot.name,
      chatId: routed.event.chatId,
      replyToMessageId,
      latestMessageId: messageId,
      isGroup: routed.isGroup,
      inboundMessageId: messageId,
      ...(statusMessageId ? { lastPatchedKey: INITIAL_STATUS_KEY } : {})
    }
  })
}

export async function openLarkTurn(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  client: LarkRestClient,
  input: Parameters<LarkTurnUi['open']>[0]
): Promise<LarkTurnSlot> {
  const slot = await turnUi.open(input)
  if (!slot.active || !slot.statusRef) {
    return slot
  }
  for (const prev of turnUi.turns.get(slot.externalId) ?? []) {
    if (prev !== slot && prev.statusRef && prev.statusRef !== slot.statusRef) {
      const old = prev.statusRef
      prev.statusRef = undefined
      clearTrailingPatchTimer(prev.meta)
      turnUi.detachStatusStop(prev.accountId, old, prev.turnId, true)
      void deletePendingStatusCard(client, stateStore, prev.accountId, old)
    }
  }
  for (const c of stateStore.listPendingStatusCards(slot.accountId, slot.externalId)) {
    if (c.messageId !== slot.statusRef) {
      void deletePendingStatusCard(client, stateStore, slot.accountId, c.messageId)
    }
  }
  return slot
}

export async function releaseLarkTurn(
  turnUi: LarkTurnUi,
  externalId: string,
  slot: LarkTurnSlot,
  merge: boolean
): Promise<void> {
  const q = turnUi.turns.get(externalId)
  if (merge && q?.length === 1 && q[0] === slot) {
    return
  }
  const idx = q ? q.indexOf(slot) : -1
  if (q && idx !== -1) {
    q.splice(idx, 1)
  }
  clearTrailingPatchTimer(slot.meta)
  const running = merge ? q?.at(-1) : undefined
  if (running) {
    turnUi.stopSlot(slot, false)
    running.deliveryIds.push(...slot.deliveryIds)
    if (slot.statusRef) {
      clearTrailingPatchTimer(running.meta)
      const hasInFlight = slot.meta.pendingPatch?.messageId === slot.statusRef
      running.meta.lastPatchedKey = hasInFlight ? undefined : slot.meta.lastPatchedKey
      if (running.meta.pendingPatch?.messageId !== slot.statusRef) {
        running.meta.pendingPatch = undefined
      }
      running.meta.failedPatchRetries = 0
      running.meta.rateLimit = slot.meta.rateLimit
      running.statusRef = slot.statusRef
      running.lastUpdatedAt = slot.lastUpdatedAt
      turnUi.bindStatusStop(running, running.statusRef)
      await turnUi.persist(running)
    }
    return
  }
  if (q?.length === 0) {
    turnUi.turns.delete(externalId)
  }
  await turnUi.retireSlot(slot)
}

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
    if (!s.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    if (turnUi.trimSlotDeliveries(s, answered)) {
      void turnUi.persist(s)
      continue
    }
    turnUi.shiftTurn(externalId, s)
    if (!cardId) {
      continue
    }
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

export function bindStatusCardDrainerCallbacks(turnUi: LarkTurnUi, stateStore: LarkStateStore) {
  return {
    claimStatusCard: async (
      client: LarkRestClient,
      extId: string,
      ids: readonly string[],
      answerId: string
    ): Promise<ClaimedLarkStatusCard | undefined> => {
      const answered = collectAnswered(turnUi, extId, ids, stateStore, answerId).filter(
        (c) => !isStatusCardRecalling(stateStore, c.appId, c.messageId)
      )
      const cards: CollectedStatusCard[] = []
      for (const c of answered) {
        const kept = stateStore.getPendingStatusCard(c.appId, c.messageId)
        // One Lark can't be asked about now is left to the sweep: the answer doesn't wait for it.
        const messageId = kept?.unsent
          ? await findKeptCard(client, stateStore, kept).catch(() => null)
          : c.messageId
        void (messageId && cards.push({ ...c, messageId }))
      }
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
    },
    recallStatusCard: (client: LarkRestClient, extId: string, ids: readonly string[]) =>
      recallAnsweredTurnCards(turnUi, client, extId, ids, stateStore),
    sweepOrphanStatusCards: (journal: ConnectorReplyJournal, _c: LarkRestClient, appId: string) =>
      turnUi.sweepOrphans(appId, journal, larkReplyAccount(appId))
  }
}
