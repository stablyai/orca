import { OrchestrationStore } from '../db/orchestration-store'
import { encodeFederatedControlMessage } from './federation-control-message'
import {
  answerSenderRelayReport,
  readAnswerSenderRelayReport
} from '../mailbox/senders/answer-sender-relay-report'
import type {
  MessageRow,
  QuestionRow,
  WorkerReportOutcome,
  FederationRelayDirection,
  FederationRelayItemRow
} from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import { clearWorkerMailCutoff } from '../db/messages/worker-mail-cutoff'
import { generateId } from '../db/generated-id'
import { runLifecycleWriteTransaction } from '../db/lifecycle-write-transaction-runner'
import {
  isWorkerStateIn,
  SETTLEABLE_WORKER_STATES
} from '../workers/reports/worker-report-admission'

function relayFromAddress(payload: string): unknown {
  try {
    const parsed: unknown = JSON.parse(payload)
    return typeof parsed === 'object' && parsed !== null && 'fromAddress' in parsed
      ? parsed.fromAddress
      : undefined
  } catch {
    return undefined
  }
}

export class FederationRelayQueueStore extends OrchestrationStore {
  private findRelayItem(
    dispatchId: string,
    direction: FederationRelayDirection,
    key: { messageId: string } | { questionId: string } | { threadId: string; from: string }
  ): FederationRelayItemRow | undefined {
    // Earlier replies used generated relay ids. Acknowledged items still identify answered questions.
    const [where, ...named] =
      'questionId' in key
        ? [
            "kind = 'reply' AND json_valid(payload) AND json_extract(payload, '$.questionId') = ? LIMIT 1",
            key.questionId
          ]
        : 'threadId' in key
          ? [
              `kind = 'peer_mail' AND json_valid(payload)
               AND json_extract(payload, '$.threadId') = ? AND json_extract(payload, '$.fromAddress') = ? LIMIT 1`,
              key.threadId,
              key.from
            ]
          : ['message_id = ?', key.messageId]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * from federation_relay_items is exactly its row type.
    return this.db
      .prepare(
        `SELECT * FROM federation_relay_items WHERE dispatch_id = ? AND direction = ? AND ${where}`
      )
      .get(dispatchId, direction, ...named) as FederationRelayItemRow | undefined
  }

  /** Whether `party` here sent mail out on this conversation that a reply answers: by the message it
   *  names, or from an older Orca by its thread. */
  sentPeerMailAnsweredBy(
    conversationId: string,
    party: string,
    { replyTo, threadId }: { replyTo?: string; threadId?: string }
  ): boolean {
    const messageId = replyTo ?? threadId
    if (messageId === undefined) {
      return false
    }
    const sent = this.findRelayItem(conversationId, 'to_home', { messageId })
    return sent?.kind === 'peer_mail'
      ? relayFromAddress(sent.payload) === party
      : replyTo === undefined &&
          this.findRelayItem(conversationId, 'to_home', { threadId: messageId, from: party }) !==
            undefined
  }

  hasQuestionReply(question: QuestionRow): boolean {
    return !!this.findRelayItem(question.dispatch_id, 'to_worker', {
      questionId: question.message_id
    })
  }

  enqueueQuestionReply(question: QuestionRow, message: MessageRow): void {
    const dispatchId = question.dispatch_id
    // The execution host settles a question once. Later replies travel as mail in its thread.
    if (question.answer_message_id !== message.id) {
      this.enqueueFederationRelay({
        dispatchId,
        direction: 'to_worker',
        kind: 'control_message',
        messageId: message.id,
        payload: encodeFederatedControlMessage({
          from: message.from_handle,
          ...(message.sender_unverified === 0 ? { senderKnown: true as const } : {}),
          subject: message.subject,
          body: message.body,
          type: message.type,
          priority: message.priority,
          threadId: question.message_id,
          payload: null
        })
      })
      return
    }
    this.enqueueFederationRelay({
      dispatchId,
      direction: 'to_worker',
      kind: 'reply',
      answerSenderReport: answerSenderRelayReport(message.answer_sender_snapshot),
      payload: JSON.stringify({
        questionId: question.message_id,
        answerMessageId: message.id,
        ...(message.sender_unverified === 0 ? { senderKnown: true } : {}),
        body: message.body
      })
    })
  }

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
      const queued =
        params.messageId &&
        this.findRelayItem(params.dispatchId, params.direction, { messageId: params.messageId })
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
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * from federation_relay_items is exactly its row type.
        const identicalReport = this.db
          .prepare(
            `SELECT * FROM federation_relay_items
           WHERE dispatch_id = ? AND direction = ? AND kind = 'worker_done'
             AND json_remove(payload, '$.senderKnown') = json_remove(?, '$.senderKnown')
             AND acked_at IS NULL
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
      this.db
        .prepare(
          `INSERT INTO federation_relay_items (
           dispatch_id, direction, sequence, message_id, kind, payload, byte_count, answer_sender_report
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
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
