import {
  orchestrationMailNotice,
  USER_MESSAGE_SOURCE
} from '../../../../shared/agent-session/journal/agent-session-message-source'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'

// Host-held sends prove non-delivery.
export const STOP_WITHDRAWAL = agentSessionFailureWords(
  agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
  { surface: 'rejection' }
)

export type UnsentSendHold =
  /** Accepted by an earlier process. */
  | { cause: 'hostRestarted' }
  /** Restrict settlement when only part of a close completed. */
  | { cause: 'chatClosed'; which?: (submission: AgentJournalSubmission) => boolean }

/** The person's send, a direct automation run, or a senderless room post (no origin); never
 *  Orca's own host send or another agent's mail. Failed start and restart both keep these. */
export function unsentSendIsOwnersWork(
  sourceKind: string | null | undefined,
  origin: 'client' | 'host' | null | undefined,
  body: AgentJournalMessageItem
): boolean {
  // Unknown source kinds must never default to personal sends.
  return (
    sourceKind === USER_MESSAGE_SOURCE.kind ||
    // Sourceless: client origin is a pre-source personal send; no origin is a room post.
    (sourceKind == null && origin !== 'host') ||
    body.origin === 'automation-run'
  )
}

/** A linked attempt returns its own row; keep direct runs recoverable alongside personal sends. */
export function unsentSendKeptAsCard(
  submission: Pick<AgentJournalSubmission, 'queuedMessageId' | 'source' | 'origin'>,
  body: AgentJournalItemBody | null
): AgentJournalMessageItem | null {
  if (submission.queuedMessageId !== undefined || body?.kind !== 'message') {
    return null
  }
  return unsentSendIsOwnersWork(submission.source?.kind, submission.origin, body) ||
    body.command ||
    orchestrationMailNotice(body.from)
    ? body
    : null
}

/** Failed initialization proves unanswered handed-over sends never ran. */
export function isUnansweredHandedOverSubmission(
  entry: Pick<
    AgentJournalSubmission,
    'handoverRecorded' | 'dispatchState' | 'handedOverAt' | 'recovered'
  >
): boolean {
  return (
    !isQueuedAgentJournalSubmission(entry) &&
    (entry.dispatchState === 'pending' ||
      (entry.dispatchState === 'unknown' && entry.recovered !== true))
  )
}
