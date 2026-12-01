import type { OrchestrationDb } from '../../db/orchestration-db'
import type { PeerMailConversationRow } from '../../db/federation/peer-mail-store'
import {
  completePeerBotRequestDelegation,
  confirmPeerBotRequestDelegation
} from '../../db/bot-requests/bot-request-delegations'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { OrchestrationError } from '../../orchestration-error'
import { isRemoteServerUnreachable } from '../remote-owned/remote-server-unreachable'
import { deliverPeerMail, peerMailPairing } from './peer-mail-delivery'
import { forgetPeerQuestionOut } from './peer-questions-out'

type Delivery = Parameters<typeof deliverPeerMail>[3]
type DeliveryRuntime = Parameters<typeof deliverPeerMail>[0]
const RETRY_DELAY_MS = 20_000
const REFUSALS = new Set([
  'bot_not_found',
  'bot_chat_not_found',
  'bot_paused',
  'bots_disabled',
  'bot_self',
  'invalid_argument',
  'request_mismatch'
])

export const nextPeerBotDeliveryAttempt = (now = Date.now()): number => now + RETRY_DELAY_MS

export function peerBotDeliveryRefused(error: unknown): boolean {
  if (
    !(error instanceof OrchestrationError) ||
    error.code === 'delivery_in_progress' ||
    isRemoteServerUnreachable(error)
  ) {
    return false
  }
  const data = error.data
  return (
    REFUSALS.has(error.code) ||
    Boolean(
      data && typeof data === 'object' && 'effectsApplied' in data && data.effectsApplied === false
    )
  )
}

/** Delivery is idempotent by message ID, including when the peer stored it but lost its response. */
export async function deliverTrackedPeerBotRequest(
  runtime: DeliveryRuntime,
  db: OrchestrationDb,
  server: OrchestrationWorkerServer,
  conversation: PeerMailConversationRow,
  message: Delivery
): ReturnType<typeof deliverPeerMail> {
  const conversationId = conversation.conversation_id
  try {
    const delivered = await deliverPeerMail(runtime, server, conversation, message)
    if (delivered.botRequest) {
      confirmPeerBotRequestDelegation(db, message.id)
    } else {
      completePeerBotRequestDelegation(db, message.id, conversationId)
    }
    return delivered
  } catch (error) {
    if (peerBotDeliveryRefused(error)) {
      completePeerBotRequestDelegation(db, message.id, conversationId)
      if (message.type === 'question') {
        forgetPeerQuestionOut(db, message.id)
      }
    }
    throw error
  }
}

/** The existing peer pull loop retries only due sends under the current pairing. */
export async function retryPeerBotDeliveries(
  runtime: DeliveryRuntime,
  db: OrchestrationDb,
  server: OrchestrationWorkerServer
): Promise<void> {
  const now = Date.now()
  const rows = db.db
    .prepare(
      `SELECT child_id, conversation_id, delivery FROM bot_request_delegations
     WHERE peer_environment_id = ? AND peer_fingerprint = ? AND delivery IS NOT NULL AND retry_at <= ?
     ORDER BY retry_at LIMIT 4`
    )
    .all(server.environmentId, peerMailPairing(server), now)
  await Promise.all(
    rows.map(async (row) => {
      if (
        typeof row.child_id !== 'string' ||
        typeof row.conversation_id !== 'string' ||
        typeof row.delivery !== 'string'
      ) {
        return
      }
      const conversation = db.getPeerMailConversation(row.conversation_id)
      if (!conversation) {
        return
      }
      const changed = db.db
        .prepare(
          `UPDATE bot_request_delegations SET retry_at = ?
       WHERE child_id = ? AND delivery IS NOT NULL AND retry_at <= ?`
        )
        .run(nextPeerBotDeliveryAttempt(now), row.child_id, now).changes
      if (changed) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendPeerMail alone stores a serialized Delivery.
        const message = JSON.parse(row.delivery) as Delivery
        await deliverTrackedPeerBotRequest(runtime, db, server, conversation, message).catch(
          () => undefined
        )
      }
    })
  )
}

export function retryPeerBotDeliveriesSoon(
  runtime: DeliveryRuntime,
  loop: { db: OrchestrationDb; retryingBotMail?: boolean },
  server: OrchestrationWorkerServer
): void {
  if (loop.retryingBotMail) {
    return
  }
  loop.retryingBotMail = true
  void retryPeerBotDeliveries(runtime, loop.db, server)
    .catch((error: unknown) =>
      console.warn('[orchestration] Retrying paired bot mail failed:', error)
    )
    .finally(() => {
      loop.retryingBotMail = false
    })
}
