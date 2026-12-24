import '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  mainAgentStatusEqual,
  type AgentMainAgentStatus
} from '../../../../../../shared/agent-status/lifecycle/main-agent-status'
import { carryPassiveWaitReason } from '../../../../../../shared/agent-status/lifecycle/passive-wait-carry'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusObservationOrigin } from '../../../../../../shared/agent-status/contracts/agent-status-observation'
import type { AgentStatusPayload } from '../contracts/agent-status-contract'

/** Byte/launch writers omit mainAgent; hook omission authoritatively clears it for mobile/CLI parity. */
const MAIN_AGENT_BLIND_ORIGINS: ReadonlySet<AgentStatusObservationOrigin> = new Set([
  'osc',
  'title',
  'launch',
  'process'
])

/** Clockless OSC/launch repaints retain mainAgent within unchanged state, like main ingest. Reuse equal objects for reference subscribers. */
export function resolveAgentStatusLiveEntryMainAgent(
  existing: AgentStatusEntry | undefined,
  payload: Pick<AgentStatusPayload, 'state' | 'mainAgent' | 'observation'>,
  agentType: AgentStatusEntry['agentType']
): AgentMainAgentStatus | undefined {
  const blindWriter =
    payload.observation !== undefined && MAIN_AGENT_BLIND_ORIGINS.has(payload.observation.origin)
  const next =
    payload.mainAgent ??
    (blindWriter && existing?.state === payload.state && existing.agentType === agentType
      ? existing.mainAgent
      : undefined)
  return mainAgentStatusEqual(existing?.mainAgent, next) ? existing?.mainAgent : next
}

/** Only repaints carry a wait: `launch` and `process` writers can open a run, and a hook's omission clears it. */
export function resolveAgentStatusLiveEntryPassiveWait(
  existing: AgentStatusEntry | undefined,
  payload: AgentStatusPayload,
  agentType: AgentStatusEntry['agentType']
): AgentStatusEntry['passiveWaitReason'] {
  const origin = payload.observation?.origin
  return origin === 'osc' || origin === 'title'
    ? carryPassiveWaitReason(existing, { ...payload, agentType })
    : payload.passiveWaitReason
}
