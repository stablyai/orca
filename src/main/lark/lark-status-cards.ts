// Lark adapter over shared LocalTurnUi: Working/Stop cards, OnIt ack reactions, in-place claim, and orphan sweep.
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import {
  INITIAL_STATUS_KEY,
  buildLiveActivityCard,
  clearTrailingPatchTimer,
  liveActivityRenderState
} from './lark-activity-patch'
import {
  deliverLarkMessage,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { isLarkTransientError } from './lark-http-transport'
import type { LarkTurnActivityState } from './lark-turn-progress'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { deletePendingStatusCard, isStatusCardUpdating } from './lark-status-card-patch'

export type LarkTurnContext = LarkDeliveryTarget &
  LarkTurnActivityState & {
    inboundMessageId: string
    /** Set on a card posted at its turn's first step: the one id every attempt is sent under. */
    requestId?: string
    /** An attempt to post it got no word back, so Lark may show it. */
    lost?: boolean
    /** The `deliveryIds` nobody @mentioned the assistant in: the card doesn't stay for them. */
    unasked?: Set<string>
    /** A later turn took the card over while the earlier one's answer was still on its way. */
    movedOn?: boolean
  }
export type LarkTurnSlot = ActiveTurnSlot<LarkTurnContext, string>
export type LarkTurnUi = LocalTurnUi<LarkTurnContext, string>
export type ClaimedLarkStatusCard = {
  messageId: string
  alreadyPatched: boolean
  alreadyFolded?: boolean
  createdAt?: number
  release: () => void
}

// Lark shows one message per request id for an hour; past that a repeat would show a second card.
const SAME_REQUEST_MS = 55 * 60_000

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
      const { statusText, key } = liveActivityRenderState(s.meta)
      const card = buildLiveActivityCard(s.meta, s.externalId, statusText, s.turnId)
      const { requestId, lost } = s.meta
      if (lost && now() - s.startedAt > SAME_REQUEST_MS) {
        return undefined
      }
      s.meta.lost = false
      const messageId = client
        ? (
            await deliverLarkMessage(client, s.meta, 'interactive', card, {
              replyInThreadDisabled,
              uuid: requestId
            }).catch((error: unknown) => {
              s.meta.lost = lost || isLarkTransientError(error)
              return null
            })
          )?.messageId
        : undefined
      if (messageId) {
        // An earlier attempt may be the one shown, with older words.
        s.meta.lastPatchedKey = lost ? undefined : key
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
      const asked = s.deliveryIds.filter((id) => !s.meta.unasked?.has(id))
      stateStore.upsertPendingStatusCard({
        appId: s.accountId,
        externalId: s.externalId,
        messageId,
        deliveryIds: asked.length > 0 ? asked : [...s.deliveryIds],
        createdAt: s.startedAt
      })
    },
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
      replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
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
