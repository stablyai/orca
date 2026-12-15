import {
  classifyDispatchRejection,
  dispatchRejectedByTransientStartFailure
} from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { ContinuationSubmission } from './structured-agent-session-continuation-verdict'

const actionRequired = new Set([
  'conversationOpenElsewhere',
  'accountSwitchInProgress',
  'agentSwitchFailed',
  'queueFull'
])

export function retryableStart(submission: ContinuationSubmission): boolean {
  const rejected = {
    ...submission,
    dispatchState: 'rejected' as const,
    reason: submission.reason ?? null
  }
  return (
    submission.dispatchState === 'rejected' &&
    submission.handoverRecorded === true &&
    submission.handedOverAt === undefined &&
    dispatchRejectedByTransientStartFailure(rejected) &&
    !actionRequired.has(classifyDispatchRejection(rejected).kind ?? '')
  )
}
