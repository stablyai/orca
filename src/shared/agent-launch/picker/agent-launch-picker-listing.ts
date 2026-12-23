import type { TuiAgent } from '../catalog/tui-agent'
import { isTuiAgent } from '../catalog/tui-agent-config'
import { filterEnabledTuiAgents, TUI_AGENT_AUTO_PICK_ORDER } from '../catalog/tui-agent-selection'
import {
  collapseDuplicateOpenCodeAgents,
  type OpenCodeDuplicateInstall
} from './opencode-duplicate-picker'
import type { AgentPickerEntry } from './agent-launch-picker'
import {
  agentMenuRowReady,
  agentMenuRowTooOld,
  type NewTabAgentMenuRow
} from './agent-launch-picker-rows'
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

/**
 * Enabled agents detected on the host, in `order` (default `TUI_AGENT_AUTO_PICK_ORDER`).
 * Null-safe: null or undefined `detected` yields `[]` (plus `kept` when given).
 */
export function listedAgentIds(args: {
  detected: Iterable<unknown> | null | undefined
  disabled?: unknown
  order?: readonly TuiAgent[]
  kept?: TuiAgent | Iterable<TuiAgent> | null
  /** Picker lists hide the second OpenCode id. Availability checks leave this unset. */
  openCodeDuplicate?: OpenCodeDuplicateInstall | null
  openCodePreferred?: TuiAgent | 'blank' | null
}): TuiAgent[] {
  const order = args.order ?? TUI_AGENT_AUTO_PICK_ORDER
  const detectedSet = new Set<TuiAgent>()
  if (args.detected) {
    for (const item of args.detected) {
      if (isTuiAgent(item)) {
        detectedSet.add(item)
      }
    }
  }
  const keptSet = new Set<TuiAgent>()
  if (typeof args.kept === 'string') {
    keptSet.add(args.kept)
  } else if (args.kept) {
    for (const item of args.kept) {
      keptSet.add(item)
    }
  }
  const disabled = Array.isArray(args.disabled)
    ? args.disabled
    : args.disabled instanceof Set
      ? [...args.disabled]
      : null
  const enabledDetected = new Set(
    filterEnabledTuiAgents(order, disabled).filter((agent) => detectedSet.has(agent))
  )
  const listed = order.filter((agent) => enabledDetected.has(agent) || keptSet.has(agent))
  const preferred = typeof args.kept === 'string' ? args.kept : (args.openCodePreferred ?? null)
  return collapseDuplicateOpenCodeAgents(listed, args.openCodeDuplicate, preferred)
}

function agentListed(
  rows: readonly NewTabAgentMenuRow[],
  agent: TuiAgent,
  kept: boolean,
  hasSurface?: boolean
): boolean {
  let launchable = false
  for (const row of rows) {
    if (row.agent !== agent) {
      continue
    }
    if (agentMenuRowReady(row) || agentMenuRowTooOld(row)) {
      return true
    }
    if (row.kind !== 'chat-unavailable') {
      launchable = true
    }
  }
  return kept && (hasSurface ?? launchable)
}

/**
 * Unsearched, a menu lists only agents the host launches as it is now or has too old to chat, plus
 * `kept` when it has a launchable row; a query or a host with none ready keeps all rows.
 */
export function listAgentMenuRows(
  rows: readonly NewTabAgentMenuRow[],
  query = '',
  kept?: TuiAgent
): NewTabAgentMenuRow[] {
  if (query.trim() || !rows.some(agentMenuRowReady)) {
    return [...rows]
  }
  return rows.filter((row) => agentListed(rows, row.agent, row.agent === kept))
}

/**
 * Unsearched, a picker lists only agents the host launches as it is now or has too old to chat, so
 * the many it lacks never flood it; a query finds any agent by name. `kept` are the agents in use,
 * which stay only when they have a launchable surface, and a host with none ready lists them all.
 */
export function listAgentPickerEntries(
  entries: readonly AgentPickerEntry[],
  query: string,
  kept: readonly (TuiAgent | null | undefined)[] = []
): AgentPickerEntry[] {
  const matched = filterAgentPickerEntries(entries, query)
  if (query.trim() || !matched.some((entry) => entry.rows.some(agentMenuRowReady))) {
    return matched
  }
  return matched.filter((entry) =>
    agentListed(entry.rows, entry.agent, kept.includes(entry.agent), entry.surfaces.length > 0)
  )
}

/**
 * The agent a picker opens on: the form's agent when ready, else `kept`, the agent in use even
 * with no ready row, else the first ready one with a surface; a host with none ready opens on any.
 */
export function agentPickerOpeningAgent(
  entries: readonly AgentPickerEntry[],
  agent: TuiAgent | null,
  kept?: TuiAgent
): TuiAgent | null {
  const ready = entries.filter((entry) => entry.rows.some(agentMenuRowReady))
  const pool = ready.length > 0 ? ready : entries
  return (
    pool.find((entry) => entry.agent === agent)?.agent ??
    entries.find((entry) => entry.agent === kept)?.agent ??
    pool.find((entry) => entry.surfaces.length > 0)?.agent ??
    pool[0]?.agent ??
    agent
  )
}
