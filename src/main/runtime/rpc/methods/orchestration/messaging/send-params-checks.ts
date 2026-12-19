import { orchestrationSkillRecoveryData } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import type { MessageRouting } from '../routing'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isConversationReportOutcome, parseRemoteWorkerPayload } from './message-payload'

/** Refuses a send whose type and recipient can never be delivered, before any effect. */
export function assertSendParamsDeliverable(params: {
  type?: string
  to?: string
  payload?: string
}): void {
  if (
    params.type === 'worker_done' &&
    !isConversationReportOutcome(parseRemoteWorkerPayload(params.payload).outcome)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'worker_done requires --outcome succeeded or --outcome failed for a current Dispatch.'
    )
  }
  if (params.to?.startsWith('task:')) {
    throw new OrchestrationError(
      'invalid_argument',
      'Task recipients are intentionally unsupported; use run:<id> or dispatch:<id>.'
    )
  }
}

export function assertSendRecipient(
  recipient: string | undefined,
  routing: MessageRouting
): asserts recipient is string {
  if (recipient) {
    return
  }
  if (routing.dispatchId && !routing.dispatch) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Dispatch ${routing.dispatchId} was not found on this Quibo. Check the --dispatch-id in your worker assignment. If it matches, ask the coordinator to check the Dispatch on the Run's host. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  throw new OrchestrationError(
    'run_required',
    'No recipient or active Dispatch Run could be resolved. No effects were applied.',
    orchestrationSkillRecoveryData()
  )
}
