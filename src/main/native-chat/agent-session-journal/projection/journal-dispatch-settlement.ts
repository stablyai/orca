import { agentJournalSubmissionProvenUnwritten } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { classifyDispatchRejection } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
// Reducer and queue settlement must agree: ignored dispatch rows cannot change card state.

/** Accepted/rejected states are terminal; late rows must never reopen them. */
export function journalDispatchRowApplies(
  submission: Pick<AgentJournalSubmission, 'dispatchState'> | undefined
): boolean {
  return (
    submission !== undefined &&
    submission.dispatchState !== 'rejected' &&
    submission.dispatchState !== 'accepted'
  )
}

/** Requeue only proven-undelivered cards; ambiguous handoffs stay spent. */
export type QueuedHandOffOutcome = 'returned' | 'waiting' | 'inDoubt'

export function queuedHandOffOutcome(
  rejected: Pick<
    AgentJournalSubmission,
    'reason' | 'rejection' | 'handoverRecorded' | 'handedOverAt' | 'answeredInTurn'
  >
): QueuedHandOffOutcome {
  if (classifyDispatchRejection(rejected).verdict !== null) {
    return 'returned'
  }
  return agentJournalSubmissionProvenUnwritten(rejected) ? 'waiting' : 'inDoubt'
}

export function queuedHandOffInDoubt(submission: AgentJournalSubmission): boolean {
  return submission.dispatchState === 'rejected'
    ? queuedHandOffOutcome(submission) === 'inDoubt'
    : journalDispatchRowApplies(submission) && !agentJournalSubmissionProvenUnwritten(submission)
}

/** A host interruption before handover is not a newer provider answer. */
export function interruptedWriterRetry(send: AgentJournalSubmission): boolean {
  return (
    send.recovered === true &&
    send.dispatchState === 'rejected' &&
    send.queuedMessageId !== undefined &&
    send.handoverRecorded === true &&
    send.handedOverAt === undefined &&
    !send.answeredInTurn &&
    (send.rejection?.kind === 'hostRestarted' || send.rejection?.kind === 'chatClosed')
  )
}
