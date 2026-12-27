import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { NewTabAgentMenuRow } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'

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

/** A ready chat-only agent is not offered under a terminal default, but the user can still pick it. */
export function isContinuationAgentPickable(
  agent: TuiAgent,
  offered: readonly TuiAgent[],
  rows: readonly NewTabAgentMenuRow[]
): boolean {
  return rows.some(
    (row) =>
      row.agent === agent &&
      row.kind !== 'chat-unavailable' &&
      (offered.includes(agent) || (row.kind === 'chat' && !row.setup))
  )
}

export function chooseInitialContinuationAgent(args: {
  availableAgents: TuiAgent[]
  automaticAgents: readonly TuiAgent[]
  sourceAgent: TuiAgent | null
  defaultAgent: unknown
}): TuiAgent | null {
  if (isTuiAgent(args.defaultAgent) && args.availableAgents.includes(args.defaultAgent)) {
    return args.defaultAgent
  }
  if (args.sourceAgent && args.availableAgents.includes(args.sourceAgent)) {
    return args.sourceAgent
  }
  return args.automaticAgents[0] ?? null
}
