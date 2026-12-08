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
  payload?: string
}): void | Promise<void> {
  if (input.type === 'worker_done' || input.type === 'heartbeat') {
    return
  }
  const combined = [
    input.subject?.trim(),
    input.body?.trim(),
    ...extractPayloadStrings(input.payload)
  ]
    .filter(Boolean)
    .join('\n')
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

const SETTLEMENT_CORE_KEYS = new Set(['taskId', 'dispatchId', 'outcome', '_orcaLifecycleRejection'])

function extractPayloadStrings(payload: string | undefined): string[] {
  const trimmed = payload?.trim()
  if (!trimmed) {
    return []
  }
  try {
    const strings: string[] = []
    collectStrings(JSON.parse(trimmed), strings)
    return strings
  } catch {
    return [trimmed]
  }
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed) {
      out.push(trimmed)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out)
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      collectStrings(entry, out)
    }
  }
}

function sanitizeWorkerDonePayload(
  to: string,
  payload: string | undefined
): { payload: string | undefined; withheld: boolean } {
  if (!payload) {
    return { payload, withheld: false }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    const decision = evaluateAgentPeerMessage({
      text: payload,
      senderSessionId: null,
      targetSessionId: to
    })
    return decision.kind === 'allow'
      ? { payload, withheld: false }
      : { payload: undefined, withheld: true }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const strings: string[] = []
    collectStrings(parsed, strings)
    const combined = strings.join('\n')
    if (!combined) {
      return { payload, withheld: false }
    }
    const decision = evaluateAgentPeerMessage({
      text: combined,
      senderSessionId: null,
      targetSessionId: to
    })
    return decision.kind === 'allow'
      ? { payload, withheld: false }
      : { payload: undefined, withheld: true }
  }

  const record = parsed as Record<string, unknown>
  const kept: Record<string, unknown> = {}
  const keptNonCoreStrings: string[] = []
  let stripped = false

  for (const [key, value] of Object.entries(record)) {
    if (SETTLEMENT_CORE_KEYS.has(key)) {
      kept[key] = value
      continue
    }
    const strings: string[] = []
    collectStrings(value, strings)
    const combined = strings.join('\n')
    if (combined) {
      const decision = evaluateAgentPeerMessage({
        text: combined,
        senderSessionId: null,
        targetSessionId: to
      })
      if (decision.kind !== 'allow') {
        stripped = true
        continue
      }
      keptNonCoreStrings.push(...strings)
    }
    kept[key] = value
  }

  // Catch instructions split across multiple free-text payload fields.
  if (keptNonCoreStrings.length > 0) {
    const combinedDecision = evaluateAgentPeerMessage({
      text: keptNonCoreStrings.join('\n'),
      senderSessionId: null,
      targetSessionId: to
    })
    if (combinedDecision.kind !== 'allow') {
      const coreOnly: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(kept)) {
        if (SETTLEMENT_CORE_KEYS.has(key)) {
          coreOnly[key] = value
        }
      }
      return { payload: JSON.stringify(coreOnly), withheld: true }
    }
  }

  return stripped ? { payload: JSON.stringify(kept), withheld: true } : { payload, withheld: false }
}

/** Withholds peer-policy-blocked or approval-required prose/payload text from `worker_done` reports while keeping settlement intact. */
export function sanitizeWorkerDoneReportProse(input: {
  to: string
  subject: string
  body?: string
  payload?: string
}): { subject: string; body?: string; payload?: string; withheld: boolean } {
  const payloadResult = sanitizeWorkerDonePayload(input.to, input.payload)
  const combined = [input.subject.trim(), input.body?.trim()].filter(Boolean).join('\n')
  if (!combined) {
    return {
      subject: input.subject,
      body: input.body,
      payload: payloadResult.payload,
      withheld: payloadResult.withheld
    }
  }
  const decision = evaluateAgentPeerMessage({
    text: combined,
    senderSessionId: null,
    targetSessionId: input.to
  })
  if (decision.kind === 'allow') {
    return {
      subject: input.subject,
      body: input.body,
      payload: payloadResult.payload,
      withheld: payloadResult.withheld
    }
  }
  const reasonText = decision.reasons.join('; ')
  return {
    subject: '[Worker report prose withheld by peer security policy]',
    body:
      decision.kind === 'require_approval'
        ? `Worker report prose was withheld because it requires human approval (${reasonText}). Dispatch settlement was still recorded.`
        : `Worker report prose was withheld because it matched Orca peer security policy (${reasonText}). Dispatch settlement was still recorded.`,
    payload: payloadResult.payload,
    withheld: true
  }
}
