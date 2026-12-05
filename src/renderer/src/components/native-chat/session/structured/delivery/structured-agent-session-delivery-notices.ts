import { agentSessionFailureDetailText } from '../../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureStatedByRow } from '../../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { classifyDispatchRejection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  selectionPauseWayOut,
  structuredAgentSessionRejectionParts
} from '../../../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import { structuredAgentSessionRejectedShownInPlace } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'
import { readerUsageLimitResetWords } from '../../../messages/notices/agent-session-reader-reset-words'

/** One shared value, so a rebuilt map re-renders no row still sending. */
const STRUCTURED_AGENT_SESSION_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const NO_COMMANDS: ReadonlySet<string> = new Set()

/** Show sending until host rows arrive and host-worded rejections afterward; settled uncertain input remains ordinary transcript content. */
export function structuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  agentName: string
  startFailures: readonly AgentSessionFailureFact[]
  commandItemIds?: ReadonlySet<string>
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, submissions } = args
  const notices = new Map<string, NativeChatDeliveryNotice>()
  // A row under the id is the host's to describe, before the sender settles from it.
  const recorded = new Set(submissions.map((submission) => submission.clientMessageId))
  for (const entry of args.pending) {
    if (entry.phase !== 'unconfirmed' && !recorded.has(entry.clientMessageId)) {
      notices.set(
        agentJournalSubmissionKey(entry.clientMessageId),
        STRUCTURED_AGENT_SESSION_DELIVERY_SENDING
      )
    }
  }
  const shown = submissions.some((submission) => submission.dispatchState === 'rejected')
    ? structuredAgentSessionRejectedShownInPlace(submissions, args.commandItemIds ?? NO_COMMANDS)
        .shown
    : new Set<string>()
  for (const submission of submissions) {
    const id = agentJournalSubmissionKey(submission.clientMessageId)
    if (submission.dispatchState === 'pending') {
      notices.set(id, STRUCTURED_AGENT_SESSION_DELIVERY_SENDING)
    } else if (submission.dispatchState === 'rejected' && shown.has(id)) {
      // A failed start's words, unless its row carries them; other sentences quote their own.
      const fact = readWholeAgentSessionFailureFact(submission.rejection)
      const statedByRow = agentSessionFailureStatedByRow(fact, args.startFailures)
      const paused = !statedByRow && fact?.kind === 'selectionUnavailableAfterSignInChange'
      // A paused send keeps the agent's own words under its line, as a failed start does.
      const detail =
        fact &&
        !statedByRow &&
        (paused ||
          classifyDispatchRejection({ reason: null, rejection: fact }).category === 'startFailed')
          ? agentSessionFailureDetailText(fact)
          : undefined
      const parts = statedByRow
        ? agentSessionWriteNotDoneParts('send')
        : structuredAgentSessionRejectionParts(submission.reason, 'send', fact, {
            agentName,
            usageLimitReset: readerUsageLimitResetWords
          })
      const wayOut = paused ? selectionPauseWayOut(fact) : null
      notices.set(id, {
        failureKind: statedByRow ? undefined : fact?.kind,
        ...(fact?.kind === 'notSignedIn' && !statedByRow
          ? { signIn: { agentName, ...(fact.account ? { account: fact.account } : {}) } }
          : {}),
        ...(paused
          ? {
              selectionPause: {
                pick: fact.selection?.which ?? 'model',
                reason: agentSessionWriteNoticeText(parts.filter((part) => part !== wayOut))
              }
            }
          : {}),
        text: agentSessionWriteNoticeText(parts),
        ...(detail ? { detail } : {})
      })
    }
  }
  return notices
}
