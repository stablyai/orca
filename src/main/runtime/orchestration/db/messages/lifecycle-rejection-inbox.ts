import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import {
  addLifecycleRejectionMarker,
  readLifecycleRejectionMarker
} from '../lifecycle-rejection-marker'
import { readMessageSenderDispatch } from './message-sender-dispatch'

function originalRejection(message: MessageRow) {
  if (
    (message.type !== 'worker_done' && message.type !== 'heartbeat') ||
    message.priority !== 'high' ||
    !message.subject.startsWith(`Rejected ${message.type}: `)
  ) {
    return undefined
  }
  const marker = readLifecycleRejectionMarker(message.payload)
  if (!marker) {
    return undefined
  }
  const body = `Orca rejected this ${message.type}: ${marker.reason}`
  return message.body === body || message.body.startsWith(`${body}\n\nOriginal body:\n`)
    ? marker
    : undefined
}

export function convertLifecycleMessageToRejection(
  this: OrchestrationDb,
  messageId: string,
  code: string,
  reason: string
): MessageRow | undefined {
  return this.commitWorkerDoneMessageMutation(() => {
    const message = this.getMessageById(messageId)
    if (
      !message ||
      !['worker_done', 'heartbeat', 'escalation', 'decision_gate'].includes(message.type)
    ) {
      return message
    }

    // Only the recorded worker owns this address after disconnection or a terminal handle change.
    const sender =
      message.delivery_contract === 'current_delivery' && readMessageSenderDispatch(this, messageId)
    const inbox =
      sender && this.getTask(sender.taskId)?.run_id === message.run_id
        ? `dispatch:${sender.dispatchId}`
        : undefined
    const noticeId = `msg_lifecycle_rejection_${messageId}`
    const previous = inbox ? this.getMessageById(noticeId) : undefined
    const notified =
      previous?.from_handle === 'orca' &&
      previous.type === 'status' &&
      previous.to_handle === inbox &&
      previous.run_id === message.run_id
    if (notified && (message.type === 'worker_done' || message.type === 'heartbeat')) {
      return message
    }
    // Pre-notice Orca wrote its decision into the report alone; new mail cannot supply this marker.
    const historical = originalRejection(message)
    const subject = historical ? message.subject : `Rejected ${message.type}: ${message.subject}`
    if (!historical) {
      const originalBody = message.body ? `\n\nOriginal body:\n${message.body}` : ''
      const payload = addLifecycleRejectionMarker(message.payload, code, reason)
      this.db
        .prepare(
          `UPDATE messages
       SET type = CASE WHEN type IN ('escalation', 'decision_gate') THEN 'status' ELSE type END,
           priority = 'high', subject = ?, body = ?, payload = ?
       WHERE id = ?`
        )
        .run(
          subject,
          `Orca rejected this ${message.type}: ${reason}${originalBody}`,
          payload,
          messageId
        )
    }

    if (inbox && !notified) {
      const rejection = historical ?? { code, reason }
      this.insertMessage({
        id: noticeId,
        from: 'orca',
        to: inbox,
        subject,
        body: `Orca rejected your ${message.type}: ${rejection.reason}`,
        type: 'status',
        priority: 'high',
        payload: JSON.stringify({
          lifecycleRejection: true,
          rejectedMessageId: messageId,
          rejectedType: message.type,
          code: rejection.code,
          reason: rejection.reason
        }),
        runId: message.run_id
      })
    }
    return historical ? message : this.getMessageById(messageId)
  })
}
