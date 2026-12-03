import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import {
  addLifecycleRejectionMarker,
  hasLifecycleRejectionMarker
} from '../lifecycle-rejection-marker'
import { readMessageSenderDispatch } from './message-sender-dispatch'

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
    // Reports without a recorded worker may predate dispatch inbox notices.
    const legacyRejection =
      !inbox &&
      message.priority === 'high' &&
      message.subject.startsWith(`Rejected ${message.type}: `) &&
      message.body.startsWith(`Orca rejected this ${message.type}: `) &&
      hasLifecycleRejectionMarker(message.payload)
    if (
      (message.type === 'worker_done' || message.type === 'heartbeat') &&
      (notified || legacyRejection)
    ) {
      return message
    }
    const subject = `Rejected ${message.type}: ${message.subject}`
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

    if (inbox && !notified) {
      this.insertMessage({
        id: noticeId,
        from: 'orca',
        to: inbox,
        subject,
        body: `Orca rejected your ${message.type}: ${reason}`,
        type: 'status',
        priority: 'high',
        payload: JSON.stringify({
          lifecycleRejection: true,
          rejectedMessageId: messageId,
          rejectedType: message.type,
          code,
          reason
        }),
        runId: message.run_id
      })
    }
    return this.getMessageById(messageId)
  })
}
