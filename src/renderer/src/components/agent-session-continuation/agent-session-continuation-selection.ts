import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { NewTabAgentMenuRow } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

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
  if (isTuiAgent(args.defaultAgent) && args.availableAgents.includes(args.defaultAgent)) {
    return args.defaultAgent
  }
  if (args.sourceAgent && args.availableAgents.includes(args.sourceAgent)) {
    return args.sourceAgent
  }
  return args.automaticAgents[0] ?? null
}

export type ContinuationCustomAgent = {
  agent: string
  label: string
  surface: 'chat' | 'terminal'
  executionHostId?: ExecutionHostId
  icon?: { url: string; monochrome: boolean } | null
}

/** Configured custom agents that can start a hand-off session, in host menu order. */
export function continuationCustomAgents(
  rows: readonly NewTabAgentMenuRow[]
): ContinuationCustomAgent[] {
  const seen = new Set<string>()
  const agents: ContinuationCustomAgent[] = []
  for (const row of rows) {
    if (row.kind !== 'chat' && row.kind !== 'terminal') {
      continue
    }
    if (row.custom !== true || seen.has(row.agent)) {
      continue
    }
    seen.add(row.agent)
    agents.push({
      agent: row.agent,
      label: row.displayName?.trim() || getAgentLabel(row.agent),
      surface: row.kind === 'chat' ? 'chat' : 'terminal',
      ...(row.executionHostId ? { executionHostId: row.executionHostId } : {}),
      icon: row.icon ?? null
    })
  }
  return agents
}
