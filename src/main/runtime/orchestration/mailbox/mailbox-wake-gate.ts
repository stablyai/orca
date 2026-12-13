import type { MailboxWakePolicy } from '../../../../shared/orchestration/mailbox/mailbox-wake-policy'
import type { MessageRow } from '../db/orchestration-records'
import { exposeUtcTimestamp } from '../db/utc-timestamp'

type WakeMessage = Pick<MessageRow, 'type' | 'priority' | 'reply_to' | 'payload' | 'created_at'>

type MailboxWakeDecision =
  | { kind: 'empty' }
  | { kind: 'default' }
  | { kind: 'wait'; deadlineAtMs: number }
  | { kind: 'wake'; reason: 'bypass' | 'threshold' | 'deadline' }

function bypassesThreshold(message: WakeMessage): boolean {
  if (
    message.priority === 'high' ||
    message.priority === 'urgent' ||
    message.type === 'question' ||
    message.type === 'escalation' ||
    message.type === 'decision_gate' ||
    message.reply_to
  ) {
    return true
  }
  if (message.type !== 'worker_done' || !message.payload) {
    return false
  }
  try {
    const report: unknown = JSON.parse(message.payload)
    return (
      typeof report === 'object' &&
      report !== null &&
      'outcome' in report &&
      report.outcome === 'failed'
    )
  } catch {
    return false
  }
}

/** One mailbox's distinct, eligible rows, after waiter, reservation and owner checks.
 * A wake releases the selected batch in order; timers must reselect, never send a snapshot. */
export function decideMailboxWake({
  mailboxHandle,
  policy,
  messages,
  nowMs
}: {
  mailboxHandle: string
  policy: MailboxWakePolicy | null | undefined
  messages: readonly WakeMessage[]
  nowMs: number
}): MailboxWakeDecision {
  if (messages.length === 0) {
    return { kind: 'empty' }
  }
  if (!policy || mailboxHandle.startsWith('dispatch:')) {
    return { kind: 'default' }
  }
  if (messages.some(bypassesThreshold)) {
    return { kind: 'wake', reason: 'bypass' }
  }
  if (messages.length >= policy.wakeEvery) {
    return { kind: 'wake', reason: 'threshold' }
  }

  let firstAtMs = Infinity
  for (const message of messages) {
    const at = Date.parse(exposeUtcTimestamp(message.created_at) ?? '')
    firstAtMs = Math.min(firstAtMs, at)
  }
  const deadlineAtMs = firstAtMs + policy.wakeDeadlineMs
  // A malformed timestamp or clock rollback must not strand the mailbox.
  if (!Number.isFinite(deadlineAtMs) || firstAtMs > nowMs || nowMs >= deadlineAtMs) {
    return { kind: 'wake', reason: 'deadline' }
  }
  return { kind: 'wait', deadlineAtMs }
}
