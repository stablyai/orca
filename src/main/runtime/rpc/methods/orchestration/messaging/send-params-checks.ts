import { orchestrationSkillRecoveryData } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import type { MessageRouting } from '../routing'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isConversationReportOutcome, parseRemoteWorkerPayload } from './message-payload'
import { evaluateAgentPeerMessage } from '../../../../../../shared/agent-conversations/agent-peer-guard-policy'

/** Refuses a send whose type and recipient can never be delivered, before any effect. */
export function assertSendParamsDeliverable(params: {
  type?: string
  to?: string
  payload?: string
  subject?: string
  body?: string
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
  if (params.type !== 'worker_done' && params.type !== 'heartbeat') {
    const combined = [params.subject?.trim(), params.body?.trim()].filter(Boolean).join('\n')
    if (combined) {
      const decision = evaluateAgentPeerMessage({
        text: combined,
        senderSessionId: null,
        targetSessionId: params.to ?? 'group'
      })
      if (decision.kind === 'block') {
        throw new OrchestrationError(
          'forbidden',
          `Blocked agent-to-agent mail: ${decision.reasons.join('; ')}. No effects were applied.`,
          { effectsApplied: false, code: decision.code }
        )
      }
    }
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
      `Dispatch ${routing.dispatchId} was not found on this Orca. Check the --dispatch-id in your worker assignment. If it matches, ask the coordinator to check the Dispatch on the Run's host. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  throw new OrchestrationError(
    'run_required',
    'No recipient or active Dispatch Run could be resolved. No effects were applied.',
    orchestrationSkillRecoveryData()
  )
}
