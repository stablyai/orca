// Closes the `orchestration.send` bypass (both point-to-point and group mail): blocks
// privilege-escalation instructions synchronously and asks the desktop user to confirm
// restricted actions when a human approval decider is active.

import {
  AGENT_PEER_REFUSAL_CODES,
  evaluateAgentPeerMessage
} from '../../../shared/agent-conversations/agent-peer-guard-policy'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { getAgentPeerApprovalDecider, requestAgentPeerApproval } from './agent-peer-approval'

export function enforceOrchestrationPeerMailGuard(input: {
  from: string
  to: string
  type?: string
  subject?: string
  body?: string
}): void | Promise<void> {
  if (input.type === 'worker_done' || input.type === 'heartbeat') {
    return
  }
  const combined = [input.subject?.trim(), input.body?.trim()].filter(Boolean).join('\n')
  if (!combined) {
    return
  }
  const decision = evaluateAgentPeerMessage({
    text: combined,
    senderSessionId: null,
    targetSessionId: input.to
  })
  if (decision.kind === 'block') {
    throw new OrchestrationError(
      'forbidden',
      `Blocked agent-to-agent mail: ${decision.reasons.join('; ')}. No effects were applied.`,
      { effectsApplied: false, code: decision.code }
    )
  }
  if (decision.kind === 'require_approval' && getAgentPeerApprovalDecider() !== null) {
    return requestAgentPeerApproval({
      senderLabel: input.from,
      senderAddress: input.from,
      targetLabel: input.to,
      targetAddress: input.to,
      reasons: decision.reasons,
      messagePreview: combined
    }).then((approval) => {
      if (!approval.allowed) {
        throw new OrchestrationError(
          'forbidden',
          `The user declined this agent-to-agent mail (${decision.reasons.join('; ')}). No effects were applied.`,
          { effectsApplied: false, code: AGENT_PEER_REFUSAL_CODES.approvalDenied }
        )
      }
    })
  }
}
