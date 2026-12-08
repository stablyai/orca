// Closes the `orchestration.send` bypass (point-to-point, worker follow-up, and group mail):
// blocks privilege escalation synchronously, requires human approval (failing closed when
// unavailable) for restricted actions, and withholds blocked prose from worker_done reports
// without preventing Dispatch settlement.

import {
  AGENT_PEER_REFUSAL_CODES,
  evaluateAgentPeerMessage
} from '../../../shared/agent-conversations/agent-peer-guard-policy'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { requestAgentPeerApproval } from './agent-peer-approval'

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
  if (decision.kind === 'require_approval') {
    return requestAgentPeerApproval({
      senderLabel: input.from,
      senderAddress: input.from,
      targetLabel: input.to,
      targetAddress: input.to,
      reasons: decision.reasons,
      messagePreview: combined
    }).then((approval) => {
      if (!approval.allowed) {
        if (approval.reason === 'unavailable') {
          throw new OrchestrationError(
            'forbidden',
            `This agent-to-agent mail requires human approval (${decision.reasons.join('; ')}), but no Orca approval dialog is available on this host. Ask the user directly. No effects were applied.`,
            { effectsApplied: false, code: AGENT_PEER_REFUSAL_CODES.approvalUnavailable }
          )
        }
        throw new OrchestrationError(
          'forbidden',
          `The user declined this agent-to-agent mail (${decision.reasons.join('; ')}). No effects were applied.`,
          { effectsApplied: false, code: AGENT_PEER_REFUSAL_CODES.approvalDenied }
        )
      }
    })
  }
}

/** Withholds peer-policy-blocked prose from `worker_done` reports while keeping settlement intact. */
export function sanitizeWorkerDoneReportProse(input: {
  to: string
  subject: string
  body?: string
}): { subject: string; body?: string; withheld: boolean } {
  const combined = [input.subject.trim(), input.body?.trim()].filter(Boolean).join('\n')
  if (!combined) {
    return { subject: input.subject, body: input.body, withheld: false }
  }
  const decision = evaluateAgentPeerMessage({
    text: combined,
    senderSessionId: null,
    targetSessionId: input.to
  })
  if (decision.kind !== 'block') {
    return { subject: input.subject, body: input.body, withheld: false }
  }
  return {
    subject: '[Worker report prose withheld by peer security policy]',
    body: `Worker report prose was withheld because it matched Orca peer security policy (${decision.reasons.join('; ')}). Dispatch settlement was still recorded.`,
    withheld: true
  }
}
