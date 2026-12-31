/** Per-message sender provenance and report-payload facts. */

import type {
  AgentMessageSender,
  OrchestrationMailMessage
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/items/bot-item-mail-sender'
import { parseBotItemMailOwnerSourced } from '../../../../../shared/bots/items/bot-item-owner'
import type { MessageRow, QuestionRow, RunRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { agentMessageSender, type SenderSnapshotResolver } from '../senders/agent-message-sender'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import { exposeUtcTimestamp } from '../../db/utc-timestamp'
import { startOutcomeReportId } from '../../workers/turn-stops/start-outcome-report'
import type { WorkerIdentity } from '../../workers/identity/worker-identity'

export type StructuredMailProvenanceCache = Map<string, WorkerIdentity | null>

export type MailSourceMessage = Pick<
  MessageRow,
  | 'id'
  | 'from_handle'
  | 'run_id'
  | 'type'
  | 'payload'
  | 'answer_sender_snapshot'
  | 'created_at'
  | 'reply_to'
> & { thread_id?: string | null; priority?: MessageRow['priority'] }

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

/** One message entry on a mail notice, preserving Orca's host-authored owner-source stamp. */
export function mailNoticeMessage(message: MailSourceMessage): OrchestrationMailMessage {
  // As `urgentOnly` selects it.
  const urgent =
    message.type === 'escalation' || message.type === 'question' || message.priority === 'urgent'
  return {
    ...(urgent ? { urgent } : {}),
    messageId: message.id,
    runId: message.run_id,
    from: message.from_handle,
    ...(message.from_handle === BOT_ITEM_MAIL_SENDER &&
    parseBotItemMailOwnerSourced(message.payload)
      ? { ownerSourced: true as const }
      : {})
  }
}

/** Per-group cache for `run:` sender resolution: shares Run, question, and historical-answer lookups
 *  within a single batch pass while preserving per-message generation and binding checks. */
export function createRunSenderCache(input: {
  address: string
  db: OrchestrationDb | null
  senderSnapshot: SenderSnapshotResolver
}) {
  const isRunAddress = input.address.startsWith('run:')
  let senderRunCached: RunRow | null | undefined
  const getSenderRun = (): RunRow | null => {
    if (senderRunCached === undefined) {
      senderRunCached = input.db?.runs.getRun(input.address.slice(4)) ?? null
    }
    return senderRunCached
  }
  const questionsByThread = new Map<string, QuestionRow | null>()
  let historicalSenderCached: AgentMessageSender | undefined
  return {
    isRunAddress,
    resolveHistoricalAnswer(message: MailSourceMessage): AgentMessageSender | undefined {
      if (!input.db || !isRunAddress || !message.thread_id) {
        return undefined
      }
      if (!questionsByThread.has(message.thread_id)) {
        questionsByThread.set(
          message.thread_id,
          input.db.questions.getQuestion(message.thread_id) ?? null
        )
      }
      const question = questionsByThread.get(message.thread_id)
      if (
        !question ||
        question.answer_message_id !== message.id ||
        question.answered_by_generation === null
      ) {
        return undefined
      }
      const run = getSenderRun()
      if (
        !run ||
        question.run_id !== run.id ||
        question.answered_by_generation !== run.consumer_generation
      ) {
        return undefined
      }
      historicalSenderCached ??= agentMessageSender(input.address, input.db, input.senderSnapshot)
      return historicalSenderCached
    },
    afterRunBinding(
      createdAt: string | undefined,
      oldestBoundCoordinator: boolean,
      oldestUtc: string | null
    ): boolean {
      const sent = createdAt ? exposeUtcTimestamp(createdAt) : null
      if (!sent) {
        return oldestBoundCoordinator || getSenderRun() !== null
      }
      if (oldestBoundCoordinator && oldestUtc && sent >= oldestUtc) {
        return true
      }
      const updatedAt = getSenderRun()?.updated_at ?? null
      return updatedAt !== null && sent >= updatedAt
    }
  }
}
