import { AGENT_HOOK_TARGETS, isAgentHookTarget, type AgentHookTarget } from './agent-hook-types'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '../../agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

export type ManagedAgentHookTarget = {
  agent: AgentHookTarget
  tuiAgent: TuiAgent
  executableCandidates: readonly string[]
}

export function agentCliPresenceTarget<T extends TuiAgent>(agent: T) {
  return {
    agent,
    tuiAgent: agent,
    executableCandidates: getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  }
}

export const MANAGED_AGENT_HOOK_TARGETS: readonly ManagedAgentHookTarget[] =
  AGENT_HOOK_TARGETS.map(agentCliPresenceTarget)

export function getManagedAgentHookTarget(
  agent: AgentHookTarget
): ManagedAgentHookTarget | undefined {
  return MANAGED_AGENT_HOOK_TARGETS.find((entry) => entry.agent === agent)
}

export function isManagedAgentHookTarget(value: unknown): value is AgentHookTarget {
  return isAgentHookTarget(value)
}
