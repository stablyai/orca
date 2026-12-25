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

/** Surface frozen at pick time, so later detection cannot undo an explicit chat-only pick. */
export function resolvePickSurface(
  agent: TuiAgent,
  detectedIds: readonly TuiAgent[] | null | undefined,
  rows: readonly NewTabAgentMenuRow[],
  surface?: 'chat' | 'terminal',
  draftSurface?: 'chat' | 'terminal'
): 'chat' | 'terminal' | undefined {
  return (
    surface ??
    draftSurface ??
    resolveContinuationSelectionSurface({ agent, detectedIds, rows, explicitlyPicked: true })
  )
}

/** A Terminal candidate preselects only with a confirmed CLI; a ready Chat candidate needs none. */
export function isContinuationStartable(
  candidate: { ready: boolean; choice?: { route: 'structured-native-chat' | 'terminal-tui' } },
  agent: TuiAgent,
  detectedIds: readonly TuiAgent[] | null | undefined
): boolean {
  return (
    candidate.ready &&
    (candidate.choice?.route === 'structured-native-chat' || detectedIds?.includes(agent) === true)
  )
}

export function chooseInitialContinuationAgent(args: {
  availableAgents: TuiAgent[]
  automaticAgents: readonly TuiAgent[]
  sourceAgent: TuiAgent | null
  defaultAgent: unknown
  /** Whether the agent can start under the saved preference; unstartable picks never displace a startable one. */
  isStartable?: (agent: TuiAgent) => boolean
}): TuiAgent | null {
  const available = (agent: TuiAgent | null | undefined): agent is TuiAgent =>
    !!agent && args.availableAgents.includes(agent)
  const legacy =
    isTuiAgent(args.defaultAgent) && available(args.defaultAgent)
      ? args.defaultAgent
      : available(args.sourceAgent)
        ? args.sourceAgent
        : (args.automaticAgents[0] ?? null)
  if (!args.isStartable) {
    return legacy
  }
  const ordered = [
    ...new Set(
      [
        isTuiAgent(args.defaultAgent) && available(args.defaultAgent) ? args.defaultAgent : null,
        available(args.sourceAgent) ? args.sourceAgent : null,
        ...args.automaticAgents.filter((agent) => args.availableAgents.includes(agent)),
        ...args.availableAgents
      ].filter((agent): agent is TuiAgent => agent !== null)
    )
  ]
  return ordered.find((agent) => args.isStartable?.(agent)) ?? legacy
}
