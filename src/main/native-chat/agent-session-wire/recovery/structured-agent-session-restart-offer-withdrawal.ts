// Compare accepted messages to the saved cursor across handle closes; persist independent proven starts.
// Reads/replays and the offer’s own continuation/start never withdraw it.

import type { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/recovery/agent-session-recovery-capsule'
import type { AgentSessionResumeMarker } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { AgentSessionJournalReads } from '../../agent-session-journal/journal-reads'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { isRestartContinuationOf } from './structured-agent-session-restart-continuation-envelope'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export type StructuredAgentSessionRestartOfferSession = Pick<
  StructuredAgentSessionHostSession,
  'journal' | 'child' | 'lastEndedChild' | 'restartResume'
>

type RestartProgressReads = Pick<AgentSessionJournalReads, 'restartProgress'>

/** Legacy offers lack cursors, so only proven startup can withdraw them. */
async function restartOfferSentSince(
  reads: RestartProgressReads,
  marker: AgentSessionResumeMarker,
  counts: (submission: AgentJournalSubmission) => boolean
): Promise<boolean> {
  const taken = marker.journalCursor
  if (!taken) {
    return false
  }
  const progress = await reads.restartProgress(taken)
  return (
    progress !== undefined &&
    (progress.epoch !== taken.epoch ||
      progress.acceptedInputs.some(
        (submission) => (submission.acceptedSequence ?? 0) > taken.sequence && counts(submission)
      ))
  )
}

/** A provider-accepted message since the restart, unlike movedOn's admitted-but-unanswered sends, settles a failure. */
export function restartOfferDeliveredSince(
  reads: RestartProgressReads,
  marker: AgentSessionResumeMarker
): Promise<boolean> {
  return restartOfferSentSince(
    reads,
    marker,
    (submission) => submission.dispatchState === 'accepted'
  )
}

export function createStructuredAgentSessionRestartOfferWithdrawal(deps: {
  sessions: ReadonlyMap<string, StructuredAgentSessionRestartOfferSession>
  capsule?: Pick<AgentSessionRecoveryCapsule, 'dismiss'>
  logger: StructuredAgentSessionLogger
  now: () => number
  enqueue: <T>(operation: () => Promise<T>) => Promise<T>
}) {
  const movedOn = async (marker: AgentSessionResumeMarker): Promise<boolean> => {
    const session = deps.sessions.get(marker.sessionId)
    if (!session) {
      return false
    }
    // Own queued/rejected continuations allow retry; handover may have delivered despite no answer.
    const accepted = await restartOfferSentSince(
      session.journal.reads,
      marker,
      (submission) =>
        !(
          (isQueuedAgentJournalSubmission(submission) || submission.dispatchState === 'rejected') &&
          isRestartContinuationOf(marker, submission.clientMessageId)
        )
    )
    // Require proven startup and its immutable opening-send identity, even after rejection.
    const started =
      session.child?.phase === 'ready'
        ? session.child
        : session.lastEndedChild?.duringStartup === false
          ? session.lastEndedChild
          : undefined
    return (
      accepted ||
      (started !== undefined &&
        !(started.startedFor !== undefined && isRestartContinuationOf(marker, started.startedFor)))
    )
  }

  return {
    movedOn,
    deliveredSince: async (marker: AgentSessionResumeMarker): Promise<boolean> => {
      const session = deps.sessions.get(marker.sessionId)
      return !!session && restartOfferDeliveredSince(session.journal.reads, marker)
    },
    /** Retire offer/failure after independent proven startup; failures log without blocking. */
    onAgentStarted: (sessionId: string): void => {
      const session = deps.sessions.get(sessionId)
      const capsule = deps.capsule
      if (!capsule || !session) {
        return
      }
      const startedFor = session.child?.startedFor
      void deps
        .enqueue(() =>
          capsule.dismiss([sessionId], deps.now(), (marker) =>
            startedFor === undefined ? false : isRestartContinuationOf(marker, startedFor)
          )
        )
        .catch(() => {
          deps.logger.warn('withdrawing a restart offer failed', {
            scope: 'restart-offer-withdraw',
            sessionId
          })
        })
    }
  }
}
