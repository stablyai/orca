import type { AgentSessionRefusalReference } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  classifyDispatchRejection,
  mailRejectionRetry
} from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { ContinuationSubmission } from './structured-agent-session-continuation-verdict'

const actionRequired = new Set([
  'conversationOpenElsewhere',
  'conversationHeldByOrcaServer',
  'accountSwitchInProgress',
  'agentSwitchFailed',
  'queueFull'
])

export function retryableStart(
  submission: ContinuationSubmission,
  refusal?: AgentSessionRefusalReference
): boolean {
  if (
    refusal?.code === 'agent_session_operation_invalid' &&
    refusal.details?.reason === 'attachFailed' &&
    refusal.details.agentInstallation
  ) {
    return false
  }
  const rejected = {
    ...submission,
    dispatchState: 'rejected' as const,
    reason: submission.reason ?? null
  }
  return (
    submission.dispatchState === 'rejected' &&
    submission.handoverRecorded === true &&
    submission.handedOverAt === undefined &&
    mailRejectionRetry(rejected).retryable === true &&
    !actionRequired.has(classifyDispatchRejection(rejected).kind ?? '')
  )
}
