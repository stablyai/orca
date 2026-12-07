import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { WorkerLifecycleOperation } from './worker-lifecycle-input'
import {
  workerLifecycleMailMessage,
  WORKER_LIFECYCLE_RESPONSE_BYTES
} from '../../../../shared/orchestration/mailbox/worker-lifecycle-response-bounds'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}
const string = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** Validate the exact projection inside the transaction, before consuming mail or answers. */
export function workerLifecycleBidirectionalResult(
  operation: Exclude<WorkerLifecycleOperation, 'worker_done'>,
  requestId: string,
  value: unknown
): Record<string, unknown> & { ok: boolean } {
  const raw = record(value)
  const base = { ok: true, requestId, operation, replayed: record(raw.mutation).replayed === true }
  let result: Record<string, unknown> & { ok: boolean }
  if (operation === 'heartbeat') {
    const lifecycle = record(raw.lifecycle)
    result = {
      ...base,
      ok: lifecycle.action === 'heartbeat_recorded',
      recorded: lifecycle.action === 'heartbeat_recorded',
      freshness: string(record(raw.message).created_at),
      ...(lifecycle.action === 'rejected' ? { code: string(lifecycle.code), rejected: true } : {})
    }
  } else if (operation === 'check') {
    if (!Array.isArray(raw.messages)) {
      throw new OrchestrationError('operation_unknown', 'Mailbox receipt is unavailable.')
    }
    const messages = raw.messages.map((value) => {
      const message = record(value)
      if (typeof message.id !== 'string' || typeof message.body !== 'string') {
        throw new OrchestrationError('operation_unknown', 'Mailbox receipt is invalid.')
      }
      return workerLifecycleMailMessage({
        id: message.id,
        type: string(message.type),
        subject: string(message.subject),
        body: message.body,
        thread_id: string(message.thread_id) ?? null,
        created_at: string(message.created_at)
      })
    })
    result = {
      ...base,
      messages,
      count: messages.length,
      deliveryId: string(raw.deliveryId) ?? null,
      deliveryAcknowledged: raw.deliveryAcknowledged === true,
      timedOut: raw.timedOut === true,
      cancelled: raw.cancelled === true,
      connectionLost: raw.connectionLost === true
    }
  } else {
    if (typeof raw.messageId !== 'string') {
      throw new OrchestrationError('operation_unknown', 'Question receipt is unavailable.')
    }
    result = {
      ...base,
      ...(operation === 'ask_resume' && raw.accepted === true
        ? { ok: false, code: 'operation_unknown' }
        : {}),
      questionId: raw.messageId,
      threadId: raw.messageId,
      answer: string(raw.answer) ?? null,
      answerMessageId: string(raw.answerMessageId),
      notice: string(raw.notice),
      told: string(raw.told),
      pending: raw.pending === true || raw.accepted === true,
      timedOut: raw.timedOut === true,
      cancelled: raw.cancelled === true,
      connectionLost: raw.connectionLost === true
    }
  }
  if (Buffer.byteLength(JSON.stringify(result)) > WORKER_LIFECYCLE_RESPONSE_BYTES) {
    throw new OrchestrationError(
      'response_too_large',
      'Lifecycle response exceeds the bounded channel; mail remains unread. Ask the coordinator to shorten it.'
    )
  }
  return result
}
