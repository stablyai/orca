import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionWriteNoticeNeedsHostUpdate,
  mobileAgentSessionWriteNoticeText
} from '../agent-session/agent-session-write-notice-copy'
import type { Translate } from '../../../i18n/mobile-i18n'
import { agentSessionVisibleFailureFacts } from '#shared/agent-session/failures/agent-session-visible-failures'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { dispatchWasWithdrawn } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionRecordedRejectionParts } from '#shared/agent-session/failures/structured-agent-session-rejection-words'
import { mobileTuiAgentLabel } from '../../../agents/mobile-tui-agents'

type MobileNativeChatUnsentNotices = {
  texts: ReadonlyMap<string, string>
  /** The notices only a newer Orca on the chat's computer fixes; their rows offer its Update. */
  hostUpdates: ReadonlySet<string>
}

const NO_NOTICES: MobileNativeChatUnsentNotices = { texts: new Map(), hostUpdates: new Set() }

// Share the empty result during streaming; Stop withdrawals are not send failures.
export function mobileNativeChatUnsentNotices(
  journal: NativeChatTurnJournal | null,
  agent: string | null | undefined,
  t: Translate,
  /** The chat's computer's shared update line, so update notices name it. */
  hostUpdate?: string,
  agentLabel: (agent: string) => string = mobileTuiAgentLabel
): MobileNativeChatUnsentNotices {
  const rejected = (journal?.submissions ?? []).filter(
    (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
  )
  if (!journal || rejected.length === 0) {
    return NO_NOTICES
  }
  const startFailures = agentSessionVisibleFailureFacts(journal.items)
  const agentName = agent ? agentLabel(agent) : undefined
  const texts = new Map<string, string>()
  const hostUpdates = new Set<string>()
  for (const submission of rejected) {
    const target = submission.targetSelection?.agent
    const rejectionAgentName =
      readWholeAgentSessionFailureFact(submission.rejection)?.kind === 'attachmentInvalid' && target
        ? agentLabel(target)
        : agentName
    const key = agentJournalSubmissionKey(submission.clientMessageId)
    const parts = structuredAgentSessionRecordedRejectionParts(
      submission,
      { agentName: rejectionAgentName },
      startFailures
    )
    texts.set(key, mobileAgentSessionWriteNoticeText(parts, t, hostUpdate))
    if (agentSessionWriteNoticeNeedsHostUpdate(parts)) {
      hostUpdates.add(key)
    }
  }
  return { texts, hostUpdates }
}
