import type { FederationRelayDirection, FederationRelayItemRow } from '../orchestration-records'
import type { FederationRelayAcknowledgment } from '../../legacy-remote/federation-relay-report-acknowledgment'
import type { OrchestrationDb } from '../orchestration-db'
import { PEER_RUN_PROGRESS_ID_GLOB } from '../peer-runs/peer-run-queue-sql'

export function listPendingFederationRelay(
  this: OrchestrationDb,
  dispatchId: string,
  direction: FederationRelayDirection,
  limit = 50
): FederationRelayItemRow[] {
  return this.db
    .prepare(
      `SELECT * FROM federation_relay_items
       WHERE dispatch_id = ? AND direction = ? AND acked_at IS NULL
       ORDER BY sequence LIMIT ?`
    )
    .all(dispatchId, direction, Math.min(Math.max(limit, 1), 50)) as FederationRelayItemRow[]
}

export function acknowledgeFederationRelay(
  this: OrchestrationDb,
  params: FederationRelayAcknowledgment
): void {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    this.settleRemoteReportsInRelayAcknowledgment(params)
    if (params.direction === 'to_home') {
      // A peer Run's only consumer is the paired Orca; once it acks relayed worker mail, mark it
      // read so unread-report triggers and indexes stop holding the finished workspace active.
      this.db
        .prepare(
          `UPDATE messages
           SET read = 1, delivered_at = COALESCE(delivered_at, datetime('now'))
           WHERE id IN (
             SELECT message_id FROM federation_relay_items
             WHERE dispatch_id = ?1 AND direction = 'to_home'
               AND acked_at IS NULL AND sequence <= ?2
               AND kind = 'worker_mail'
           )
             AND read = 0
             AND EXISTS (
               SELECT 1 FROM peer_runs pr
               WHERE pr.conversation_id = ?1 AND messages.to_handle = 'run:' || pr.run_id
             )`
        )
        .run(params.dispatchId, params.throughSequence)
      // A pending snapshot's replacement has a newer sequence, so an older ACK leaves it queued.
      this.db
        .prepare(
          `DELETE FROM federation_relay_items
           WHERE dispatch_id = ? AND direction = 'to_home' AND acked_at IS NULL AND sequence <= ?
             AND kind = 'worker_state' AND message_id GLOB '${PEER_RUN_PROGRESS_ID_GLOB}'`
        )
        .run(params.dispatchId, params.throughSequence)
    }
    this.db
      .prepare(
        `UPDATE federation_relay_items SET acked_at = datetime('now')
         WHERE dispatch_id = ? AND direction = ? AND acked_at IS NULL AND sequence <= ?`
      )
      .run(params.dispatchId, params.direction, params.throughSequence)
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export type FederationRelayAckMethods = {
  listPendingFederationRelay: typeof listPendingFederationRelay
  acknowledgeFederationRelay: typeof acknowledgeFederationRelay
}

export function attachFederationRelayAck(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    listPendingFederationRelay,
    acknowledgeFederationRelay
  })
}
