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
import type { RuntimeRequestGuard } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

type Delivery = Parameters<typeof deliverPeerMail>[3]
type DeliveryRuntime = Parameters<typeof deliverPeerMail>[0]
type DeliveryFence = { parentId: string } | { retryAt: number }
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
  message: Delivery,
  fence?: DeliveryFence
): ReturnType<typeof deliverPeerMail> {
  const conversationId = conversation.conversation_id
  const prepareGuard = fence ? botDeliveryGuard(db, message.id, conversationId, fence) : undefined
  try {
    const delivered = await deliverPeerMail(runtime, server, conversation, message, prepareGuard)
    if (delivered.botRequest === false) {
      completePeerBotRequestDelegation(db, message.id, conversationId)
    } else {
      // Older peers acknowledge receipt without identifying what admitted it.
      confirmPeerBotRequestDelegation(db, message.id)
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

function botDeliveryGuard(
  db: OrchestrationDb,
  childId: string,
  conversationId: string,
  fence: DeliveryFence
): RuntimeRequestGuard {
  return async () => () => {
    // Check at dispatch after waiting for the connection and contract verification.
    const stillOwed =
      'parentId' in fence
        ? db.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(fence.parentId)
        : db.db
            .prepare(
              `SELECT 1 FROM bot_request_delegations d JOIN messages m ON m.id = d.parent_id
         WHERE d.child_id = ? AND d.conversation_id = ? AND d.retry_at = ? AND d.delivery IS NOT NULL`
            )
            .get(childId, conversationId, fence.retryAt)
    if (!stillOwed) {
      throw new OrchestrationError(
        'request_cancelled',
        'This delegated request is no longer pending.',
        {
          effectsApplied: false
        }
      )
    }
  }
}

/** The existing peer pull loop retries only due sends under the current pairing. */
export async function retryPeerBotDeliveries(
  runtime: DeliveryRuntime,
  db: OrchestrationDb,
  server: OrchestrationWorkerServer
): Promise<void> {
  const now = Date.now()
  const retryAt = nextPeerBotDeliveryAttempt(now)
  const rows = db.db
    .prepare(
      `SELECT child_id, conversation_id, delivery FROM bot_request_delegations d
     WHERE peer_environment_id = ? AND peer_fingerprint = ? AND delivery IS NOT NULL AND retry_at <= ?
       AND EXISTS (SELECT 1 FROM messages m WHERE m.id = d.parent_id)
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
        .run(retryAt, row.child_id, now).changes
      if (changed) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendPeerMail alone stores a serialized Delivery.
        const message = JSON.parse(row.delivery) as Delivery
        await deliverTrackedPeerBotRequest(runtime, db, server, conversation, message, {
          retryAt
        }).catch(() => undefined)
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
