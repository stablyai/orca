import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentInterruptInferenceRequest } from '#shared/agent-status/lifecycle/agent-interrupt-intent'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

function equivalentInterruptAgentType(
  actual: AgentType | undefined,
  baseline: AgentType | undefined
): boolean {
  const normalizedActual = actual === 'unknown' ? undefined : actual
  const normalizedBaseline = baseline === 'unknown' ? undefined : baseline
  return normalizedActual === normalizedBaseline
}

/** Whether the row is still the working turn the interrupt was typed at. */
export function matchesInterruptBaseline(
  row: EnrichedAgentHookEventPayload,
  request: AgentInterruptInferenceRequest
): boolean {
  return (
    row.payload.state === 'working' &&
    equivalentInterruptAgentType(row.payload.agentType, request.baselineAgentType) &&
    row.payload.prompt === request.baselinePrompt &&
    row.receivedAt === request.baselineUpdatedAt &&
    row.stateStartedAt === request.baselineStateStartedAt &&
    Date.now() - row.receivedAt <= AGENT_STATUS_STALE_AFTER_MS
  )
}
