/** Per-message sender provenance, report-payload facts, and historical answer-sender evidence. */

import type { AgentMessageSender } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { agentMessageSender, type SenderSnapshotResolver } from '../senders/agent-message-sender'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import { startOutcomeReportId } from '../../workers/turn-stops/start-outcome-report'
import type { WorkerIdentity } from '../../workers/identity/worker-identity'

export type StructuredMailProvenanceCache = Map<string, WorkerIdentity | null>

export type MailSourceMessage = Pick<
  MessageRow,
  'id' | 'from_handle' | 'run_id' | 'type' | 'payload' | 'answer_sender_snapshot' | 'created_at'
> & { thread_id?: string | null }

export type ReportFact =
  | { kind: 'mail' }
  | { kind: 'invalid' }
  | { kind: 'valid'; dispatchId: string }

/** The Dispatch whose start outcome this is when Orca itself wrote it: only the runtime mints that
 *  id, and the Dispatch is the one recorded when the mail was filed, not one the mail claims. */
export function orcaStartOutcome(
  message: MailSourceMessage,
  recorded: WorkerIdentity | null
): string | undefined {
  return message.type === 'escalation' &&
    recorded &&
    message.id === startOutcomeReportId(recorded.dispatchId)
    ? recorded.dispatchId
    : undefined
}

/** The worker this mail was recorded from when it was written. */
export function recordedWorker(
  db: OrchestrationDb | null,
  message: MailSourceMessage,
  provenanceCache?: StructuredMailProvenanceCache
): WorkerIdentity | null {
  if (provenanceCache?.has(message.id)) {
    return provenanceCache.get(message.id) ?? null
  }
  try {
    const worker = db ? readMessageSenderDispatch(db, message.id) : null
    provenanceCache?.set(message.id, worker)
    return worker
  } catch {
    // Failure to resolve a label must not block delivery.
    return null
  }
}

export function reportFact(message: MailSourceMessage): ReportFact {
  if (message.type !== 'worker_done') {
    return { kind: 'mail' }
  }
  if (message.payload) {
    try {
      const payload: unknown = JSON.parse(message.payload)
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'dispatchId' in payload &&
        typeof payload.dispatchId === 'string' &&
        payload.dispatchId.length > 0
      ) {
        return { kind: 'valid', dispatchId: payload.dispatchId }
      }
    } catch {
      // Invalid evidence stays unknown; delivery and the other messages remain intact.
    }
  }
  return { kind: 'invalid' }
}

/** Old answers may use today's binding only while the exact accepted answer generation still owns it. */
export function historicalAnswerSender(
  message: MailSourceMessage,
  db: OrchestrationDb | null,
  snapshot: SenderSnapshotResolver
): AgentMessageSender | undefined {
  if (!db || !message.from_handle.startsWith('run:') || !message.thread_id) {
    return
  }
  const question = db.getQuestion(message.thread_id)
  const run = db.getRun(message.from_handle.slice(4))
  if (
    !question ||
    question.answer_message_id !== message.id ||
    question.run_id !== run?.id ||
    question.answered_by_generation === null ||
    question.answered_by_generation !== run.consumer_generation
  ) {
    return
  }
  return agentMessageSender(message.from_handle, db, snapshot)
}
