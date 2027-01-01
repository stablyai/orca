import { OrchestrationStore } from '../orchestration-store'
import type { FederationRelayDirection, FederationRelayItemRow } from '../orchestration-records'
import type { FederationRelayAcknowledgment } from '../../legacy-remote/federation-relay-report-acknowledgment'
import {
  COMPACT_WORKER_STATE_SQL,
  WORKER_STATE_MAX_BYTES,
  PEER_RUN_PROGRESS_ID_GLOB
} from '../peer-runs/peer-run-queue-sql'

type DirectedRelayItem<Direction> = FederationRelayItemRow & { direction: Direction }

export class FederationRelayAckStore extends OrchestrationStore {
  listPendingFederationRelay<Direction extends FederationRelayDirection>(
    dispatchId: string,
    direction: Direction,
    limit = 50
  ): DirectedRelayItem<Direction>[] {
    // Old rows counted characters. Compact only the outgoing copy, keeping the stored
    // sequence and payload intact for retries until the receiver acknowledges them.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection preserves the relay row and the filtered direction.
    const items = this.db
      .prepare(
        `SELECT dispatch_id, direction, sequence, message_id, kind, byte_count, answer_sender_report,
          acked_at, created_at,
          CASE WHEN kind = 'worker_state' AND length(CAST(payload AS BLOB)) > ${WORKER_STATE_MAX_BYTES}
            AND json_valid(payload) THEN ${COMPACT_WORKER_STATE_SQL} ELSE payload END AS payload
         FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = ? AND acked_at IS NULL
         ORDER BY sequence LIMIT ?`
      )
      .all(
        dispatchId,
        direction,
        Math.min(Math.max(limit, 1), 50)
      ) as DirectedRelayItem<Direction>[]
    for (const item of items) {
      if (item.kind === 'worker_state') {
        item.byte_count = Buffer.byteLength(item.payload)
      }
    }
    return items
  }

  acknowledgeFederationRelay(params: FederationRelayAcknowledgment): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.orchestration.relayReports.settleRemoteReportsInRelayAcknowledgment(params)
      if (params.direction === 'to_home') {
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
}
