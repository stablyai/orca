import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

export function isContinuationAgentAllowed(
  agent: TuiAgent,
  sourceAgent: TuiAgent | null | undefined,
  avoidSourceAgent = false
): boolean {
  // Launch modes of the same CLI still share its usage limit.
  return (
    !avoidSourceAgent ||
    !sourceAgent ||
    TUI_AGENT_CONFIG[agent].expectedProcess !== TUI_AGENT_CONFIG[sourceAgent].expectedProcess
  )
}

export function chooseInitialContinuationAgent(args: {
  availableAgents: TuiAgent[]
  automaticAgents: readonly TuiAgent[]
  sourceAgent: TuiAgent | null
  defaultAgent: unknown
}): TuiAgent | null {
  const defaultAvailable =
    isTuiAgent(args.defaultAgent) && args.availableAgents.includes(args.defaultAgent)
      ? args.defaultAgent
      : null

  if (args.sourceAgent) {
    if (defaultAvailable && isContinuationAgentAllowed(defaultAvailable, args.sourceAgent, true)) {
      return defaultAvailable
    }
    const otherAutomatic = args.automaticAgents.find(
      (agent) =>
        args.availableAgents.includes(agent) &&
        isContinuationAgentAllowed(agent, args.sourceAgent, true)
    )
    if (otherAutomatic) {
      return otherAutomatic
    }
    const otherAvailable = args.availableAgents.find((agent) =>
      isContinuationAgentAllowed(agent, args.sourceAgent, true)
    )
    if (otherAvailable) {
      return otherAvailable
    }
  }

  if (args.sourceAgent && args.availableAgents.includes(args.sourceAgent)) {
    return args.sourceAgent
  }
  if (defaultAvailable) {
    return defaultAvailable
  }
  return args.automaticAgents[0] ?? null
}
