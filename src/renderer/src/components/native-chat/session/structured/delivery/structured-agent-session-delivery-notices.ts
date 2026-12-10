import { agentSessionFailureDetailText } from '../../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureStatedByRow } from '../../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { classifyDispatchRejection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionRejectionParts } from '../../../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import { structuredAgentSessionRejectedShownInPlace } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { translate } from '@/i18n/i18n'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import {
  dismissStructuredAgentSessionPendingSend,
  retryStructuredAgentSessionPendingSend
} from './structured-agent-session-message-sender'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'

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
  /** Rows of mail another agent sent through Orca, by item id. */
  mailItemIds?: ReadonlySet<string>
  /** Present only when the chat's host can retry mail it refused to start for. */
  retryBlockedMail?: () => Promise<boolean>
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, submissions } = args
  const notices = new Map<string, NativeChatDeliveryNotice>()
  // A row under the id is the host's to describe, before the sender settles from it.
  const recorded = new Set(submissions.map((submission) => submission.clientMessageId))
  for (const entry of args.pending) {
    if (entry.phase !== 'unconfirmed' && !recorded.has(entry.clientMessageId)) {
      const id = agentJournalSubmissionKey(entry.clientMessageId)
      const targetAgent = entry.targetSelection?.agent
      if (entry.uploadState === 'uploading') {
        notices.set(id, {
          sending: true,
          ...(targetAgent ? { targetAgent } : {}),
          waiting: true,
          text: translate(
            'components.native-chat.composer.waitingForUpload',
            'Waiting for upload to finish…'
          ),
          onDismiss: () => dismissStructuredAgentSessionPendingSend(entry.clientMessageId)
        })
      } else if (entry.uploadState === 'failed') {
        notices.set(id, {
          sending: true,
          ...(targetAgent ? { targetAgent } : {}),
          text:
            entry.uploadFailureReason === 'stalled'
              ? translate(
                  'components.native-chat.composer.uploadStalled',
                  'Upload stalled — check your connection and retry'
                )
              : translate('components.native-chat.composer.uploadFailed', 'Upload failed'),
          onRetry: () => retryStructuredAgentSessionPendingSend(entry.clientMessageId),
          onDismiss: () => dismissStructuredAgentSessionPendingSend(entry.clientMessageId)
        })
      } else {
        notices.set(
          id,
          targetAgent ? { sending: true, targetAgent } : STRUCTURED_AGENT_SESSION_DELIVERY_SENDING
        )
      }
    }
  }
  const shown = submissions.some((submission) => submission.dispatchState === 'rejected')
    ? structuredAgentSessionRejectedShownInPlace(submissions, args.commandItemIds ?? NO_COMMANDS)
        .shown
    : new Set<string>()
  for (const submission of submissions) {
    const id = agentJournalSubmissionKey(submission.clientMessageId)
    if (submission.dispatchState === 'pending') {
      const targetAgent = submission.targetSelection?.agent
      notices.set(
        id,
        targetAgent ? { sending: true, targetAgent } : STRUCTURED_AGENT_SESSION_DELIVERY_SENDING
      )
    } else if (submission.dispatchState === 'rejected' && shown.has(id)) {
      // A failed start's words, unless its row carries them; other sentences quote their own.
      const fact = readWholeAgentSessionFailureFact(submission.rejection)
      const retry = args.retryBlockedMail
      // Only a refusal before handover is retryable on the host (#63345).
      if (
        retry &&
        fact?.kind === 'conversationOpenElsewhere' &&
        submission.handedOverAt === undefined &&
        args.mailItemIds?.has(id)
      ) {
        notices.set(id, {
          waiting: true,
          text: translate(
            'components.native-chat.blockedMail.notDelivered',
            'Not delivered. Codex is open elsewhere.'
          ),
          blockedMail: { key: submission.payloadFingerprint, retry }
        })
        continue
      }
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
  return notices
}
