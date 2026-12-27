import { OrchestrationStore } from '../db/orchestration-store'
import type {
  WorkerReportOutcome,
  FederationRelayDirection,
  FederationRelayItemRow
} from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import {
  isWorkerStateIn,
  SETTLEABLE_WORKER_STATES
} from '../workers/reports/worker-report-admission'

function isRelayItem(row: Record<string, unknown>): row is FederationRelayItemRow {
  return (
    typeof row.dispatch_id === 'string' &&
    (row.direction === 'to_home' || row.direction === 'to_worker') &&
    typeof row.sequence === 'number' &&
    typeof row.message_id === 'string' &&
    typeof row.kind === 'string' &&
    typeof row.payload === 'string' &&
    typeof row.byte_count === 'number' &&
    (row.answer_sender_report === undefined ||
      row.answer_sender_report === null ||
      typeof row.answer_sender_report === 'string') &&
    (row.acked_at === null || typeof row.acked_at === 'string') &&
    typeof row.created_at === 'string'
  )
}

export class FederationRelayItemStore extends OrchestrationStore {
  getFederationRelayItem(
    dispatchId: string,
    direction: FederationRelayDirection,
    key: number | { messageId: string }
  ): FederationRelayItemRow | undefined {
    const bySequence = typeof key === 'number'
    const row = this.db
      .prepare(
        `SELECT * FROM federation_relay_items
       WHERE dispatch_id = ? AND direction = ? AND ${bySequence ? 'sequence' : 'message_id'} = ?`
      )
      .get(dispatchId, direction, bySequence ? key : key.messageId)
    if (row && !isRelayItem(row)) {
      throw new Error('Invalid federation relay item.')
    }
    return row
  }

  settleRemoteAttachmentInRelayTransaction(
    dispatchId: string,
    outcome: WorkerReportOutcome | undefined,
    stage = 'worker_report_queued'
  ): void {
    return this.notifyCrewAfter('settleRemoteAttachmentInRelayTransaction', dispatchId, () => {
      if (!outcome) {
        return
      }
      const attachment =
        this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
      const state = outcome === 'succeeded' ? 'succeeded' : 'failed'
      if (!attachment) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Remote Dispatch ${dispatchId} was not found.`
        )
      }
      if (attachment.state === state) {
        return
      }
      if (!isWorkerStateIn(SETTLEABLE_WORKER_STATES, attachment.state)) {
        throw new OrchestrationError(
          'request_mismatch',
          `Remote Dispatch ${dispatchId} cannot settle as ${state} from ${attachment.state}.`
        )
      }
      this.db
        .prepare(
          `UPDATE remote_dispatch_attachments
       SET state = ?, stage = ?, capability_hash = NULL,
           updated_at = datetime('now')
       WHERE dispatch_id = ? AND state = ?`
        )
        .run(state, stage, dispatchId, attachment.state)
    })
  }
}
