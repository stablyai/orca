// Lark adapter over shared LocalTurnUi: Working/Stop cards, OnIt ack reactions, in-place claim, and orphan sweep.
import { isSingleCardStatus, initialLarkStatus } from './lark-single-card-scope'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import { INITIAL_STATUS_KEY, clearTrailingPatchTimer } from './lark-activity-patch'
import {
  deliverLarkMessage,
  shouldUseSingleCard,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import type { LarkTurnActivityState } from './lark-turn-progress'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling,
  isStatusCardUpdating
} from './lark-status-card-patch'

export type LarkTurnContext = LarkDeliveryTarget &
  LarkTurnActivityState & { inboundMessageId: string; singleCardAsker?: string }
export type LarkTurnSlot = ActiveTurnSlot<LarkTurnContext, string>
export type LarkTurnUi = LocalTurnUi<LarkTurnContext, string>
export type ClaimedLarkStatusCard = {
  messageId: string
  singleCard?: boolean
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
    postStatus: async (s) => {
      const client = getClient(s.accountId)
      const card = buildStatusCard({
        ...(await initialLarkStatus(client, s.meta.singleCard, s.meta.chatId)),
        canStop: true,
        stopValue: {
          action: 'stop',
          externalId: s.externalId,
          ...(s.turnId !== undefined ? { turnId: String(s.turnId) } : {})
        }
      })
      if (!client) {
        return
      }
      const result = await deliverLarkMessage(client, s.meta, 'interactive', card, {
        ...(s.meta.singleCard ? { uuid: s.meta.inboundMessageId } : {}),
        replyInThreadDisabled
      }).catch(() => null)
      const messageId = result?.messageId
      if (messageId) {
        s.meta.lastPatchedKey = INITIAL_STATUS_KEY
      }
      return messageId
    },
    removeStatus: async (appId, id) => {
      const card = stateStore.listPendingStatusCards(appId).find((c) => c.messageId === id)
      if (card?.patchedAnswerDeliveryId) {
        if (!isStatusCardUpdating(stateStore, appId, id)) {
          stateStore.removePendingStatusCard(appId, id)
        }
        return
      }
      const client = getClient(appId)
      if (client) {
        await deletePendingStatusCard(client, stateStore, appId, id)
      }
    },
    persistStatus: (s, messageId) =>
      stateStore.upsertPendingStatusCard({
        appId: s.accountId,
        externalId: s.externalId,
        messageId,
        deliveryIds: [...s.deliveryIds],
        createdAt: s.startedAt,
        singleCard: s.meta.singleCard,
        singleCardAsker:
          s.deliveryIds[0] === s.meta.inboundMessageId ? s.meta.singleCardAsker : undefined
      }),
    listPersistedStatuses: (appId) =>
      stateStore
        .listPendingStatusCards(appId)
        .filter((c) => !c.singleCardRoot || !isSingleCardStatus(stateStore, c))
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
  const singleCard = shouldUseSingleCard(routed) || undefined
  return openLarkTurn(turnUi, stateStore, client, {
    accountId: appId,
    externalId,
    deliveryId: messageId,
    existingStatusRef: statusMessageId,
    meta: {
      appId,
      botName: routed.bot.name,
      chatId: routed.event.chatId,
      replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
      isGroup: routed.isGroup,
      inboundMessageId: messageId,
      singleCard,
      singleCardAsker: singleCard ? routed.event.senderOpenId : undefined,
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
    if (!cardId || !s.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    if (turnUi.trimSlotDeliveries(s, answered)) {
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
        ...(isSingleCardStatus(stateStore, card) ? { singleCard: true } : {}),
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
    },
    recallStatusCard: (client: LarkRestClient, extId: string, ids: readonly string[]) =>
      recallAnsweredTurnCards(turnUi, client, extId, ids, stateStore),
    sweepOrphanStatusCards: (journal: ConnectorReplyJournal, _c: LarkRestClient, appId: string) =>
      turnUi.sweepOrphans(appId, journal, larkReplyAccount(appId))
  }
}
