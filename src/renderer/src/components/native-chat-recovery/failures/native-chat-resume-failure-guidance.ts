import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import { isAgentSessionWireRefusalCode } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentSessionRefusalDetails } from '../../../../../shared/agent-session/failures/agent-session-refusal-details'

/** Offer retry only for recoverable refusals; newer chat work or a standing provider refusal requires continuing in the chat.
 * Each text is a one-line reason beside the row's own action buttons, so it names the cause, not the fix. */

export type ResumeFailureAction = 'open' | 'retry' | 'dismiss'

export type ResumeFailureGuidance = {
  text: string
  primary: ResumeFailureAction
  secondary: ResumeFailureAction | null
}

const RETRYABLE_OWNERSHIP = new Set([
  'agent_session_ownership_unknown',
  'execution_owner_reconciling'
])
const RETRYABLE_DELIVERY = new Set(['agent_session_not_attached', 'agent_session_send_failed'])
const NOT_RESUMABLE = new Set([
  'structured_agent_session_unsupported',
  'agent_session_identity_required'
])

/** Respect host retryability; older hosts omit it and retain selectable rows. */
export function resumeFailureSelectable(failure: Pick<ResumeFailure, 'retryable'>): boolean {
  return failure.retryable !== false
}

/** `details` rides the host's failure row; an older host omits it and the code alone decides. */
type GuidedFailure = Pick<ResumeFailure, 'outcome' | 'reason' | 'retryable'> & { details?: unknown }

export function resumeFailureGuidance(
  failure: GuidedFailure,
  t?: Translate
): ResumeFailureGuidance {
  const guidance = reasonGuidance(failure, t)
  // The host already knows a retry would not run, whatever the reason suggests.
  return !resumeFailureSelectable(failure) &&
    (guidance.primary === 'retry' || guidance.secondary === 'retry')
    ? { text: manualContinuationText(t), primary: 'open', secondary: 'dismiss' }
    : guidance
}

/** Whether Retry is offered for this failure: the rule the resume toast and the status bar use. */
export function resumeFailureRetryable(failure: GuidedFailure): boolean {
  const guidance = resumeFailureGuidance(failure)
  return (
    resumeFailureSelectable(failure) &&
    (guidance.primary === 'retry' || guidance.secondary === 'retry')
  )
}

function manualContinuationText(t: Translate = translate): string {
  return t('auto.components.NativeChatResumeFailureGuidance.fallbackShort', 'Couldn’t resume.')
}

/** The host's own reason for the refusal, when this build can name it. */
function detailReason(failure: GuidedFailure): string | undefined {
  const { reason } = failure
  return isAgentSessionWireRefusalCode(reason)
    ? readAgentSessionRefusalDetails(reason, failure.details)?.reason
    : undefined
}

const NOT_INSTALLED = new Set(['cliMissing', 'runtimeNotInstalled'])
const CONVERSATION_GONE = new Set(['savedConversationMissing', 'transcriptNotFound'])
const MAY_STILL_RUN = new Set(['ownerUnproven', 'previousExitUnverifiable'])

/** Start refusals say what stands in the way; opening the chat shows the full words and the fix. */
function startGuidance(detail: string | undefined, t: Translate): ResumeFailureGuidance | null {
  const open = (text: string): ResumeFailureGuidance => ({
    text,
    primary: 'open',
    secondary: 'retry'
  })
  if (detail === 'notSignedIn') {
    return open(
      t('auto.components.NativeChatResumeFailureGuidance.notSignedInShort', 'Not signed in.')
    )
  }
  if (detail !== undefined && NOT_INSTALLED.has(detail)) {
    return open(
      t(
        'auto.components.NativeChatResumeFailureGuidance.notInstalledShort',
        'The agent isn’t installed.'
      )
    )
  }
  if (detail === 'agentCommandNotRunnable') {
    return open(
      t(
        'auto.components.NativeChatResumeFailureGuidance.commandNotRunnableShort',
        'Its Command in Settings didn’t start the agent.'
      )
    )
  }
  if (detail !== undefined && CONVERSATION_GONE.has(detail)) {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.conversationGoneShort',
        'Its saved conversation is gone.'
      ),
      primary: 'open',
      secondary: 'dismiss'
    }
  }
  if (detail === 'historyInOtherAccount') {
    return open(
      t(
        'auto.components.NativeChatResumeFailureGuidance.otherAccountShort',
        'Its conversation is in another account.'
      )
    )
  }
  if (detail === 'launchFolderMissing') {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.folderGoneShort',
        'Its folder is gone.'
      ),
      primary: 'open',
      secondary: 'dismiss'
    }
  }
  if (detail === 'providerStartFailed') {
    return open(
      t(
        'auto.components.NativeChatResumeFailureGuidance.startFailedShort',
        'The agent didn’t start.'
      )
    )
  }
  return null
}

function reasonGuidance(failure: GuidedFailure, t: Translate = translate): ResumeFailureGuidance {
  if (failure.outcome === 'unconfirmed') {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.unconfirmedShort',
        'Couldn’t confirm it continued.'
      ),
      primary: 'open',
      secondary: null
    }
  }
  const reason = failure.reason
  if (reason === 'agent_session_restart_work_superseded') {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.supersededShort',
        'New work arrived after the restart.'
      ),
      primary: 'open',
      secondary: null
    }
  }
  if (reason === 'agent_session_conflict') {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.conflictShort',
        'Open in another window or terminal.'
      ),
      primary: 'retry',
      secondary: 'open'
    }
  }
  const detail = detailReason(failure)
  if (
    reason === 'agent_session_ownership_unknown' &&
    detail !== undefined &&
    MAY_STILL_RUN.has(detail)
  ) {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.mayStillRunShort',
        'Its agent may still be running.'
      ),
      primary: 'retry',
      secondary: 'open'
    }
  }
  if (RETRYABLE_OWNERSHIP.has(reason)) {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.ownershipUnknownShort',
        'Not ready to resume yet.'
      ),
      primary: 'retry',
      secondary: 'open'
    }
  }
  if (RETRYABLE_DELIVERY.has(reason)) {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.notAttachedShort',
        'Didn’t reconnect.'
      ),
      primary: 'retry',
      secondary: 'open'
    }
  }
  if (reason === 'agent_session_dispatch_rejected') {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.dispatchRejectedShort',
        'The agent declined to continue.'
      ),
      primary: 'open',
      secondary: null
    }
  }
  const start = startGuidance(detail, t)
  if (start) {
    return start
  }
  if (NOT_RESUMABLE.has(reason)) {
    return {
      text: t(
        'auto.components.NativeChatResumeFailureGuidance.unsupportedShort',
        'Quibo can’t resume this agent.'
      ),
      primary: 'open',
      secondary: 'dismiss'
    }
  }
  return { text: manualContinuationText(t), primary: 'open', secondary: 'retry' }
}
