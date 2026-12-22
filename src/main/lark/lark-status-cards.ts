// Lark adapter over shared LocalTurnUi: Working/Stop cards, OnIt ack reactions, in-place claim, and orphan sweep.
import { hasPendingHandoff } from './lark-state-codec'
import { initialLarkStatus } from './lark-single-card-scope'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import { INITIAL_STATUS_KEY, clearTrailingPatchTimer } from './lark-activity-patch'
import {
  deliverLarkMessage,
  shouldUseSingleCard,
  notifyLarkDispatchFailed,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import type { LarkTurnActivityState } from './lark-turn-progress'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { deletePendingStatusCard, isStatusCardUpdating } from './lark-status-card-patch'

export type LarkTurnContext = LarkDeliveryTarget &
  LarkTurnActivityState & { inboundMessageId: string; singleCardAsker?: string }
export type LarkTurnSlot = ActiveTurnSlot<LarkTurnContext, string>
export type LarkTurnUi = LocalTurnUi<LarkTurnContext, string>
export type ClaimedLarkStatusCard = {
  messageId: string
  singleCard?: boolean
  partialIds?: string[]
  onPartialSent?: () => void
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
      if (!client && s.meta.singleCard) {
        throw new Error('Lark disconnected before posting request card')
      }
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
      }).catch(async (error: unknown) => {
        if (s.meta.singleCard) {
          await notifyLarkDispatchFailed(client, s.meta.inboundMessageId, s.meta.inboundMessageId)
          throw error
        }
        return null
      })
      const messageId = result?.messageId
      if (s.meta.singleCard && !messageId) {
        await notifyLarkDispatchFailed(client, s.meta.inboundMessageId, s.meta.inboundMessageId)
        throw new Error('Missing original Lark card ID')
      }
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
    persistStatus: (s, messageId) => {
      const current = stateStore.getPendingStatusCard(s.accountId, messageId)
      stateStore.upsertPendingStatusCard({
        ...current,
        ...(s.meta.singleCard && s.turnId !== undefined && s.turnId !== current?.singleCardTurnId
          ? { singleCardTurnId: s.turnId, singleCardTurnEnded: false }
          : {}),
        appId: s.accountId,
        externalId: s.externalId,
        messageId,
        deliveryIds: [...s.deliveryIds],
        createdAt: s.startedAt,
        singleCard: s.meta.singleCard,
        singleCardAsker:
          s.deliveryIds[0] === s.meta.inboundMessageId ? s.meta.singleCardAsker : undefined
      })
    },
    listPersistedStatuses: (appId) =>
      stateStore
        .listPendingStatusCards(appId)
        .filter(
          (c) =>
            !hasPendingHandoff(c) &&
            (c.singleCardTurnId === undefined || c.singleCardTurnEnded) &&
            (!c.singleCard ||
              c.patchConfirmed ||
              (!c.patchedAnswerDeliveryId && !c.singleCardReplies?.length))
        )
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
    if (
      prev !== slot &&
      !prev.meta.singleCard &&
      prev.statusRef &&
      prev.statusRef !== slot.statusRef
    ) {
      const old = prev.statusRef
      prev.statusRef = undefined
      clearTrailingPatchTimer(prev.meta)
      turnUi.detachStatusStop(prev.accountId, old, prev.turnId, true)
      void deletePendingStatusCard(client, stateStore, prev.accountId, old)
    }
  }
  for (const c of stateStore.listPendingStatusCards(slot.accountId, slot.externalId)) {
    if (!c.singleCard && c.messageId !== slot.statusRef) {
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
