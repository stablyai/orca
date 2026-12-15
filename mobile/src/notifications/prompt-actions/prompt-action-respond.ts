import type { AgentPromptRespondResult } from '../../../../src/shared/rpc-contract/agent-prompt-params'
import { loadHosts } from '../../host-catalog/host-store'
import { openHostLogicalClient } from '../../transport/connection/host-logical-client'
import { resolveHostIdForFingerprint } from '../payload-identity/push-host-fingerprint'
import type { OrcaPushPayload } from '../payload-identity/push-payload'
import { optionForDecision } from './prompt-action-choice'
import type { PromptDecision } from './prompt-action-ids'
import { agentPromptRespond } from './prompt-action-operations'

const RESPOND_TIMEOUT_MS = 20_000

export type PromptActionOutcome = 'answered' | 'stale' | 'needs-phone' | 'changed' | 'unavailable'

/** Answers one prompt through the paired host. Never throws: every failure maps to an outcome. */
export async function respondToPrompt(input: {
  payload: OrcaPushPayload
  decision: PromptDecision
  operationId: string
}): Promise<PromptActionOutcome> {
  const { payload, decision, operationId } = input
  if (!payload.prompt) {
    return 'needs-phone'
  }
  const option = optionForDecision(payload.prompt, decision)
  if (!option) {
    return 'needs-phone'
  }
  try {
    const hosts = await loadHosts()
    const hostId = resolveHostIdForFingerprint(payload.hostFingerprint, hosts)
    const host = hosts.find((candidate) => candidate.id === hostId)
    if (!host) {
      return 'unavailable'
    }
    const client = openHostLogicalClient(host, () => {})
    try {
      const result = agentPromptRespond.interpret(
        await agentPromptRespond.request(
          client,
          {
            promptId: payload.prompt.promptId,
            optionId: option.optionId,
            clientOperationId: operationId
          },
          { timeoutMs: RESPOND_TIMEOUT_MS, budgetSpansConnect: true }
        )
      )
      return outcomeForResult(result)
    } finally {
      client.close()
    }
  } catch {
    return 'unavailable'
  }
}

export function outcomeForResult(result: AgentPromptRespondResult): PromptActionOutcome {
  if (result.ok) {
    return 'answered'
  }
  // The prompt is gone or already answered elsewhere: nothing left to do, nothing to retry.
  if (result.reason === 'stale' || result.reason === 'not_found') {
    return 'stale'
  }
  // The host is reachable but this option is no longer offered: the prompt changed under the tap.
  return result.reason === 'rejected' ? 'changed' : 'unavailable'
}
