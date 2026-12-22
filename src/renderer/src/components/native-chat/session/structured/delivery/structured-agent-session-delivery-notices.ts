import { agentSessionFailureDetailText } from '../../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import type { VisibleAgentSessionFailure } from '../../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { classifyDispatchRejection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionRecordedRejection } from '../../../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import { structuredAgentSessionRejectedShownInPlace } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { translate } from '@/i18n/i18n'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import { nativeChatUploadDeliveryNoticeView } from '../../../attachments/uploads/native-chat-upload-refusal-copy'
import {
  dismissStructuredAgentSessionPendingSend,
  retryStructuredAgentSessionPendingSend
} from './structured-agent-session-message-sender'
import type {
  StructuredAgentSessionPendingSend,
  StructuredAgentSessionUploadFailureReason
} from './structured-agent-session-pending-sends'

/** One shared value, so a rebuilt map re-renders no row still sending. */
const STRUCTURED_AGENT_SESSION_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const NO_COMMANDS: ReadonlySet<string> = new Set()

/** Uploading or upload-failed delivery notice shared by structured chats and remote bot groups. */
export function nativeChatUploadDeliveryNotice(args: {
  uploadState: 'uploading' | 'failed' | undefined
  stalled?: boolean
  uploadFailureReason?: StructuredAgentSessionUploadFailureReason
  targetAgent?: AgentType
  onRetry: () => void
  onDismiss: () => void
}): NativeChatDeliveryNotice | undefined {
  if (args.uploadState === 'uploading') {
    return {
      sending: true,
      ...(args.targetAgent ? { targetAgent: args.targetAgent } : {}),
      waiting: true,
      text: translate(
        'components.native-chat.composer.waitingForUpload',
        'Waiting for upload to finish…'
      ),
      onDismiss: args.onDismiss
    }
  }
  if (args.uploadState === 'failed') {
    const reason = args.uploadFailureReason ?? (args.stalled ? 'stalled' : undefined)
    const view =
      reason !== undefined
        ? nativeChatUploadDeliveryNoticeView(reason)
        : { text: translate('components.native-chat.composer.uploadFailed', 'Upload failed') }
    return {
      sending: true,
      ...(args.targetAgent ? { targetAgent: args.targetAgent } : {}),
      ...view,
      onRetry: args.onRetry,
      onDismiss: args.onDismiss
    }
  }
  return undefined
}

/** Show sending until host rows arrive and host-worded rejections afterward; settled uncertain input remains ordinary transcript content. */
export function structuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  agentName: string
  hostAgentName?: string
  startFailures: readonly VisibleAgentSessionFailure[]
  commandItemIds?: ReadonlySet<string>
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, submissions } = args
  const notices = new Map<string, NativeChatDeliveryNotice>()
  // A row under the id is the host's to describe, before the sender settles from it.
  const recorded = new Set(submissions.map((submission) => submission.clientMessageId))
  for (const entry of args.pending) {
    if (entry.phase !== 'unconfirmed' && !recorded.has(entry.clientMessageId)) {
      const id = agentJournalSubmissionKey(entry.clientMessageId)
      const targetAgent = entry.targetSelection?.agent
      const uploadNotice = nativeChatUploadDeliveryNotice({
        uploadState: entry.uploadState,
        stalled: entry.uploadFailureReason === 'stalled',
        uploadFailureReason: entry.uploadFailureReason,
        ...(targetAgent ? { targetAgent } : {}),
        onRetry: () => retryStructuredAgentSessionPendingSend(entry.clientMessageId),
        onDismiss: () => dismissStructuredAgentSessionPendingSend(entry.clientMessageId)
      })
      if (uploadNotice) {
        notices.set(id, uploadNotice)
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
      const { fact, parts, previousAgentName } = structuredAgentSessionRecordedRejection(
        submission,
        { agentName },
        args.startFailures,
        args.hostAgentName
      )
      const detail =
        fact &&
        classifyDispatchRejection({ reason: null, rejection: fact }).category === 'startFailed'
          ? agentSessionFailureDetailText(fact)
          : undefined
      notices.set(id, {
        failureKind: fact?.kind,
        ...(fact?.kind === 'notSignedIn'
          ? {
              signIn: {
                agentName: previousAgentName ?? agentName,
                ...(previousAgentName ? { historical: true } : {}),
                ...(fact.account ? { account: fact.account } : {})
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
