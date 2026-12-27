import { OrchestrationStore } from '../db/orchestration-store'
import { readAnswerSenderRelayReport } from '../mailbox/senders/answer-sender-relay-report'
import type {
  WorkerReportOutcome,
  FederationRelayDirection,
  FederationRelayItemRow
} from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import { clearWorkerMailCutoff } from '../db/messages/worker-mail-cutoff'
import { CONTROL_MAIL_ID_SQL } from '../db/questions/question-threads'
import { generateId } from '../db/generated-id'
import { runLifecycleWriteTransaction } from '../db/lifecycle-write-transaction-runner'
import {
  isWorkerStateIn,
  SETTLEABLE_WORKER_STATES
} from '../workers/reports/worker-report-admission'

export class FederationRelayQueueStore extends OrchestrationStore {
  enqueueFederationRelay(params: {
    dispatchId: string
    direction: FederationRelayDirection
    kind: string
    payload: string
    messageId?: string
    settleRemoteOutcome?: WorkerReportOutcome
    answerSenderReport?: unknown
    remoteQuestion?: true
    onInserted?: (sequence: number) => void
  }): FederationRelayItemRow {
    const answer = readAnswerSenderRelayReport(params.answerSenderReport)
    const byteCount = Buffer.byteLength(params.payload, 'utf8')
    const messageId = params.messageId ?? generateId('relay')
    if (byteCount > 64 * 1024) {
      throw new OrchestrationError(
        'relay_quota_exceeded',
        'A federated orchestration message cannot exceed 64 KiB.'
      )
    }
    // Nests as a savepoint, so a caller can commit its own record of the report with it.
    return runLifecycleWriteTransaction(this.db, 'federation_relay_enqueue', () => {
      // A stable message id makes a repeated report a no-op.
      const queued =
        params.messageId &&
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * from federation_relay_items is exactly its row type.
        (this.db
          .prepare(
            'SELECT * FROM federation_relay_items WHERE dispatch_id = ? AND direction = ? AND message_id = ?'
          )
          .get(params.dispatchId, params.direction, params.messageId) as
          | FederationRelayItemRow
          | undefined)
      if (queued) {
        return queued
      }
      if (params.settleRemoteOutcome) {
        const attachment = this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
          params.dispatchId
        )
        if (!attachment || !isWorkerStateIn(SETTLEABLE_WORKER_STATES, attachment.state)) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Remote Dispatch ${params.dispatchId} is not active.`
          )
        }
      }
      if (params.kind === 'heartbeat') {
        const heartbeat = this.db
          .prepare(
            `SELECT * FROM federation_relay_items
           WHERE dispatch_id = ? AND direction = ? AND kind = 'heartbeat'
             AND acked_at IS NULL
           ORDER BY sequence DESC LIMIT 1`
          )
          .get(params.dispatchId, params.direction) as FederationRelayItemRow | undefined
        if (heartbeat) {
          this.db
            .prepare(
              `UPDATE federation_relay_items
             SET payload = ?, byte_count = ?, created_at = datetime('now')
             WHERE dispatch_id = ? AND direction = ? AND sequence = ?`
            )
            .run(params.payload, byteCount, params.dispatchId, params.direction, heartbeat.sequence)
          return this.orchestration.relayItems.getFederationRelayItem(
            params.dispatchId,
            params.direction,
            heartbeat.sequence
          )!
        }
      }
      if (params.kind === 'worker_done') {
        const identicalReport = this.db
          .prepare(
            `SELECT * FROM federation_relay_items
           WHERE dispatch_id = ? AND direction = ? AND kind = 'worker_done'
             AND payload = ? AND acked_at IS NULL
           ORDER BY sequence DESC LIMIT 1`
          )
          .get(params.dispatchId, params.direction, params.payload) as
          | FederationRelayItemRow
          | undefined
        if (identicalReport) {
          this.orchestration.relayItems.settleRemoteAttachmentInRelayTransaction(
            params.dispatchId,
            params.settleRemoteOutcome
          )
          return identicalReport
        }
      }
      const quota = this.db
        .prepare(
          `SELECT COUNT(*) AS count, COALESCE(SUM(byte_count), 0) AS bytes
         FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = ? AND acked_at IS NULL`
        )
        .get(params.dispatchId, params.direction) as { count: number; bytes: number }
      if (quota.count >= 256 || quota.bytes + byteCount > 1024 * 1024) {
        if (params.kind === 'worker_done') {
          const heartbeat = this.db
            .prepare(
              `SELECT * FROM federation_relay_items
             WHERE dispatch_id = ? AND direction = ? AND kind = 'heartbeat'
               AND acked_at IS NULL
             ORDER BY sequence LIMIT 1`
            )
            .get(params.dispatchId, params.direction) as FederationRelayItemRow | undefined
          if (heartbeat) {
            this.db
              .prepare(
                `UPDATE federation_relay_items
               SET message_id = ?, kind = ?, payload = ?, byte_count = ?,
                   created_at = datetime('now')
               WHERE dispatch_id = ? AND direction = ? AND sequence = ?`
              )
              .run(
                messageId,
                params.kind,
                params.payload,
                byteCount,
                params.dispatchId,
                params.direction,
                heartbeat.sequence
              )
            clearWorkerMailCutoff(this.db, params.dispatchId)
            this.orchestration.relayItems.settleRemoteAttachmentInRelayTransaction(
              params.dispatchId,
              params.settleRemoteOutcome
            )
            return this.orchestration.relayItems.getFederationRelayItem(
              params.dispatchId,
              params.direction,
              heartbeat.sequence
            )!
          }
        }
        throw new OrchestrationError(
          'relay_quota_exceeded',
          "Messages waiting for that computer are full; nothing was sent. They'll be delivered when it reconnects."
        )
      }
      const latest = this.db
        .prepare(
          `SELECT COALESCE(MAX(sequence), 0) AS sequence
         FROM federation_relay_items WHERE dispatch_id = ? AND direction = ?`
        )
        .get(params.dispatchId, params.direction) as { sequence: number }
      const sequence = latest.sequence + 1
      const stampHold =
        params.direction === 'to_worker' &&
        params.kind === 'control_message' &&
        params.messageId === undefined
      this.db
        .prepare(
          `INSERT INTO federation_relay_items (
           dispatch_id, direction, sequence, message_id, kind, payload, byte_count, answer_sender_report
         ) VALUES (?1, ?2, ?3, ${stampHold ? CONTROL_MAIL_ID_SQL : '?4'}, ?5, ?6, ?7, ?8)`
        )
        .run(
          params.dispatchId,
          params.direction,
          sequence,
          messageId,
          params.kind,
          params.payload,
          byteCount,
          answer ? JSON.stringify(answer) : null
        )
      if (params.direction === 'to_home' && params.kind !== 'heartbeat') {
        clearWorkerMailCutoff(this.db, params.dispatchId)
      }
      params.onInserted?.(sequence)
      if (params.remoteQuestion) {
        this.db
          .prepare(
            `INSERT INTO remote_questions (message_id, dispatch_id)
           VALUES (?, ?)`
          )
          .run(messageId, params.dispatchId)
      }
      this.orchestration.relayItems.settleRemoteAttachmentInRelayTransaction(
        params.dispatchId,
        params.settleRemoteOutcome
      )
      return this.orchestration.relayItems.getFederationRelayItem(
        params.dispatchId,
        params.direction,
        sequence
      )!
    })
  }
}
