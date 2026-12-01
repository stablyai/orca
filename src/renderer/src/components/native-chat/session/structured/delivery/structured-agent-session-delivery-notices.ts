import { agentSessionFailureDetailText } from '../../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import {
  agentSessionFailureFact,
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../../shared/agent-session/failures/agent-session-failure'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import { agentSessionFailureStatedByRow } from '../../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { classifyDispatchRejection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionRejectionParts } from '../../../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import { structuredAgentSessionRejectedShownInPlace } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'

/** One shared value, so a rebuilt map re-renders no row still sending. */
const STRUCTURED_AGENT_SESSION_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const NO_COMMANDS: ReadonlySet<string> = new Set()
const STALLED_TURN_SEND_FACT = agentSessionFailureFact('unconfirmed')

export type NativeChatDeliveryNoticeMap = ReadonlyMap<string, NativeChatDeliveryNotice> & {
  /** O(1) hint so transcriptTailRow skips scanning shownRows when no sending notice exists. */
  readonly hasSending?: boolean
}

/** Stalled-turn notices depend only on submissions, so pending-send changes reuse them. */
export function structuredAgentSessionStalledTurnNotices(
  submissions: readonly AgentJournalSubmission[],
  agentName: string
): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const notices = new Map<string, NativeChatDeliveryNotice>()
  for (const submission of submissions) {
    if (
      submission.dispatchState === 'unknown' &&
      submission.reason === AGENT_SESSION_STALLED_TURN_SEND_REASON
    ) {
      notices.set(agentJournalSubmissionKey(submission.clientMessageId), {
        text: agentSessionWriteNoticeText(
          structuredAgentSessionRejectionParts(null, 'send', STALLED_TURN_SEND_FACT, { agentName })
        )
      })
    }
  }
  return notices
}

/** Show sending until host rows arrive and host-worded rejections afterward; settled uncertain input remains ordinary transcript content. */
export function structuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  agentName: string
  startFailures: readonly AgentSessionFailureFact[]
  commandItemIds?: ReadonlySet<string>
  stalledTurnNotices?: ReadonlyMap<string, NativeChatDeliveryNotice>
}): NativeChatDeliveryNoticeMap {
  const { agentName, submissions } = args
  const stalled =
    args.stalledTurnNotices ?? structuredAgentSessionStalledTurnNotices(submissions, agentName)
  const notices = new Map<string, NativeChatDeliveryNotice>()
  let hasSending = false
  // A row under the id is the host's to describe, before the sender settles from it.
  const recorded = new Set(submissions.map((submission) => submission.clientMessageId))
  for (const entry of args.pending) {
    if (entry.phase !== 'unconfirmed' && !recorded.has(entry.clientMessageId)) {
      hasSending = true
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
      hasSending = true
      notices.set(id, STRUCTURED_AGENT_SESSION_DELIVERY_SENDING)
    } else if (stalled.has(id)) {
      notices.set(id, stalled.get(id)!)
    } else if (submission.dispatchState === 'rejected' && shown.has(id)) {
      // A failed start's words, unless its row carries them; other sentences quote their own.
      const fact = readWholeAgentSessionFailureFact(submission.rejection)
      const statedByRow = agentSessionFailureStatedByRow(fact, args.startFailures)
      const detail =
        fact &&
        classifyDispatchRejection({ reason: null, rejection: fact }).category === 'startFailed' &&
        !statedByRow
          ? agentSessionFailureDetailText(fact)
          : undefined
      notices.set(id, {
        failureKind: statedByRow ? undefined : fact?.kind,
        ...(fact?.kind === 'notSignedIn' && !statedByRow
          ? { signIn: { agentName, ...(fact.account ? { account: fact.account } : {}) } }
          : {}),
        text: agentSessionWriteNoticeText(
          statedByRow
            ? agentSessionWriteNotDoneParts('send')
            : structuredAgentSessionRejectionParts(submission.reason, 'send', fact, { agentName })
        ),
        ...(detail ? { detail } : {})
      })
    }
  }
  return Object.assign(notices, { hasSending })
}
