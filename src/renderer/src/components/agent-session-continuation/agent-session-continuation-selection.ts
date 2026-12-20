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

function hasReadyChatRow(rows: readonly NewTabAgentMenuRow[], agent: TuiAgent): boolean {
  return rows.some((row) => row.agent === agent && row.kind === 'chat' && row.setup !== true)
}

/** Offered rows stay pickable, including a setup chat; an unoffered ready chat row also counts. */
export function isContinuationAgentPickable(
  agent: TuiAgent,
  offered: readonly TuiAgent[],
  rows: readonly NewTabAgentMenuRow[]
): boolean {
  return (
    rows.some((row) => row.agent === agent && row.kind !== 'chat-unavailable') &&
    (offered.includes(agent) || hasReadyChatRow(rows, agent))
  )
}

/**
 * Surface for selection: an explicit pick wins; only an explicit pick of a chat-only agent
 * (no detected CLI, ready chat row) synthesizes Chat, so a Terminal preference is never
 * overridden for a preselected agent.
 */
export function resolveContinuationSelectionSurface(args: {
  agent: TuiAgent | null
  detectedIds: readonly TuiAgent[] | null | undefined
  rows: readonly NewTabAgentMenuRow[]
  explicitlyPicked: boolean
  pickedSurface?: 'chat' | 'terminal'
}): 'chat' | 'terminal' | undefined {
  if (args.pickedSurface) {
    return args.pickedSurface
  }
  if (!args.explicitlyPicked || !args.agent || args.detectedIds?.includes(args.agent)) {
    return undefined
  }
  return hasReadyChatRow(args.rows, args.agent) ? 'chat' : undefined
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
