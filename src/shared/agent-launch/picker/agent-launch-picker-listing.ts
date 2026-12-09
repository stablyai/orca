import type { TuiAgent } from '../catalog/tui-agent'
import { filterEnabledTuiAgents } from '../catalog/tui-agent-selection'
import type { AgentPickerEntry } from './agent-launch-picker'
import { agentMenuRowReady, type NewTabAgentMenuRow } from './agent-launch-picker-rows'
import { filterAgentPickerEntries } from './agent-launch-picker-search'

export const AGENT_INSTALL_OFFER_AGENTS: readonly TuiAgent[] = ['claude', 'codex']

export function isAgentMenuZeroReady(
  model:
    | {
        state: string
        rows?: readonly NewTabAgentMenuRow[]
        detection?: {
          detectedIds: readonly string[] | null
          detectionFailed?: boolean
          needsServerUpdate?: boolean
        }
      }
    | undefined
): boolean {
  if (model?.state !== 'settled') {
    return false
  }
  if (
    model.detection &&
    (model.detection.needsServerUpdate ||
      (model.detection.detectedIds === null && model.detection.detectionFailed))
  ) {
    return false
  }
  return !(model.rows ?? []).some(agentMenuRowReady)
}

export function agentInstallOfferCandidates(disabled?: Iterable<unknown> | null): TuiAgent[] {
  return filterEnabledTuiAgents(AGENT_INSTALL_OFFER_AGENTS, disabled)
}

function agentListed(
  rows: readonly NewTabAgentMenuRow[],
  agent: TuiAgent,
  kept?: TuiAgent,
  hasSurface?: boolean
): boolean {
  let launchable = false
  for (const row of rows) {
    if (row.agent !== agent) {
      continue
    }
    if (agentMenuRowReady(row)) {
      return true
    }
    if (row.kind !== 'chat-unavailable') {
      launchable = true
    }
  }
  return agent === kept && (hasSurface ?? launchable)
}

/**
 * Unsearched, a menu lists only agents the host launches as it is now, plus `kept` when it has
 * a launchable row; a query or a host with none ready keeps all rows.
 */
export function listAgentMenuRows(
  rows: readonly NewTabAgentMenuRow[],
  query = '',
  kept?: TuiAgent
): NewTabAgentMenuRow[] {
  if (query.trim() || !rows.some(agentMenuRowReady)) {
    return [...rows]
  }
  return rows.filter((row) => agentListed(rows, row.agent, kept))
}

/**
 * Unsearched, a picker lists only agents the host launches as it is now, so the many it lacks
 * never flood it; a query finds any agent by name. `kept` is the agent in use, which stays only
 * when it has a launchable surface, and a host with none ready lists them all.
 */
export function listAgentPickerEntries(
  entries: readonly AgentPickerEntry[],
  query: string,
  kept?: TuiAgent
): AgentPickerEntry[] {
  const matched = filterAgentPickerEntries(entries, query)
  if (query.trim() || !matched.some((entry) => entry.rows.some(agentMenuRowReady))) {
    return matched
  }
  return matched.filter((entry) =>
    agentListed(entry.rows, entry.agent, kept, entry.surfaces.length > 0)
  )
}
