import type { OrchestrationDb } from '../orchestration-db'

/**
 * The paired Orca that coordinates a peer Run here asks for items of its queue home again, after it
 * lost them past their acknowledgment: they are pending again, in their order, for its next pull.
 * Only its own Run's queue; `through` bounds the range. Returns how many items are pending again,
 * or undefined when the conversation is not a peer Run's queue of that Orca.
 */
export function replayPeerRunQueue(
  db: OrchestrationDb,
  peerFingerprint: string,
  params: { conversationId: string; afterSequence: number; throughSequence?: number }
): number | undefined {
  const owned = db.db
    .prepare(
      `SELECT 1 FROM peer_runs pr
       JOIN peer_mail_conversations c ON c.conversation_id = pr.conversation_id
       WHERE pr.conversation_id = ? AND c.role = 'peer' AND c.peer_fingerprint = ?`
    )
    .get(params.conversationId, peerFingerprint)
  if (!owned) {
    return undefined
  }
  const result = db.db
    .prepare(
      `UPDATE federation_relay_items SET acked_at = NULL
       WHERE dispatch_id = ? AND direction = 'to_home' AND acked_at IS NOT NULL
         AND sequence > ? AND (? IS NULL OR sequence <= ?)`
    )
    .run(
      params.conversationId,
      params.afterSequence,
      params.throughSequence ?? null,
      params.throughSequence ?? null
    )
  return Number(result.changes)
}
