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

/** Launch-ready mirrors agentMenuRowReady: cli/terminal rows, or a chat that needs no setup. */
function rowLaunchReady(row: NewTabAgentMenuRow): boolean {
  return (
    row.kind === 'cli' || row.kind === 'terminal' || (row.kind === 'chat' && row.setup !== true)
  )
}

/** A launch-ready row (never a setup-only chat), offered by inventory or a ready chat row. */
export function isContinuationAgentPickable(
  agent: TuiAgent,
  offered: readonly TuiAgent[],
  rows: readonly NewTabAgentMenuRow[]
): boolean {
  return (
    rows.some((row) => row.agent === agent && rowLaunchReady(row)) &&
    (offered.includes(agent) ||
      rows.some((row) => row.agent === agent && row.kind === 'chat' && row.setup !== true))
  )
}

export function chooseInitialContinuationAgent(args: {
  availableAgents: TuiAgent[]
  automaticAgents: readonly TuiAgent[]
  sourceAgent: TuiAgent | null
  defaultAgent: unknown
}): TuiAgent | null {
  if (args.sourceAgent && args.availableAgents.includes(args.sourceAgent)) {
    return args.sourceAgent
  }
  if (isTuiAgent(args.defaultAgent) && args.availableAgents.includes(args.defaultAgent)) {
    return args.defaultAgent
  }
  return args.automaticAgents[0] ?? null
}
