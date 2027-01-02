import {
  agentPickerEntryWords,
  agentPickerIsLiteralTerm,
  agentPickerRawQueryTerms,
  pickerAgentWordScore,
  resolveQueryAgents
} from './agent-launch-picker-match'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry } from './agent-launch-picker'

/**
 * Agents a query names first, then the active tab; the active tab leads when it matches the query
 * itself, unless a query term is an exact agent id.
 */
export function orderedPriorityAgents(
  entries: readonly AgentPickerEntry[],
  queryAgents: readonly TuiAgent[],
  paneAgent: TuiAgent | undefined,
  rawTerms: readonly string[]
): TuiAgent[] {
  const agents = [...queryAgents]
  if (!paneAgent) {
    return agents
  }
  const paneEntry = entries.find((entry) => entry.agent === paneAgent)
  // Why: "ant" in the Ante tab is both Antigravity's alias and Ante's own prefix; the active tab wins.
  const paneMatches =
    paneEntry !== undefined &&
    rawTerms.length > 0 &&
    rawTerms.every(
      (term) =>
        !agentPickerIsLiteralTerm(term) &&
        pickerAgentWordScore(term, agentPickerEntryWords(paneEntry)) > 0
    )
  // Why: an exact agent id names that agent explicitly; e.g. `claude` in the Agent Teams tab must
  // lead with Claude's models rather than letting the active tab's matching words outrank it.
  const exactAgentNamed = queryAgents.some((agent) => rawTerms.includes(agent))
  if (paneMatches && !exactAgentNamed) {
    return [paneAgent, ...agents.filter((agent) => agent !== paneAgent)]
  }
  if (!agents.includes(paneAgent)) {
    agents.push(paneAgent)
  }
  return agents
}

/** Orders matching agent rows with the same named-agent and active-tab priority as model results. */
export function orderAgentPickerAgentRows(
  entries: readonly AgentPickerEntry[],
  rows: readonly AgentPickerEntry[],
  query: string,
  paneAgent: TuiAgent | undefined
): AgentPickerEntry[] {
  const rawTerms = agentPickerRawQueryTerms(query)
  const priorityAgents = orderedPriorityAgents(
    entries,
    resolveQueryAgents(entries, rawTerms),
    paneAgent,
    rawTerms
  )
  if (!priorityAgents.length) {
    return [...rows]
  }
  const priority = new Set(priorityAgents)
  return [
    ...priorityAgents.flatMap((agent) => rows.filter((row) => row.agent === agent)),
    ...rows.filter((row) => !priority.has(row.agent))
  ]
}

function paneRowsFirst<T>(
  items: readonly T[],
  paneAgent: TuiAgent,
  agentOf: (item: T) => TuiAgent
): boolean {
  let seenOther = false
  for (const item of items) {
    if (agentOf(item) === paneAgent) {
      if (seenOther) {
        return false
      }
    } else {
      seenOther = true
    }
  }
  return true
}

/**
 * Whether grouping the active tab's rows ahead of "Other agents" keeps row priority. When the query
 * names another agent, flat order may put its row before the pane's matching models; grouping must
 * not move that named agent under "Other agents", so require the combined sequence to be pane-first.
 */
export function agentPickerPaneRowsCanGroup(
  agentRows: readonly { agent: TuiAgent }[],
  resultRows: readonly { entry: { agent: TuiAgent } }[],
  paneAgent: TuiAgent | undefined,
  namedOtherAgent: boolean
): boolean {
  if (paneAgent === undefined) {
    return false
  }
  if (
    !paneRowsFirst(agentRows, paneAgent, (row) => row.agent) ||
    !paneRowsFirst(resultRows, paneAgent, (row) => row.entry.agent)
  ) {
    return false
  }
  if (!namedOtherAgent) {
    return true
  }
  return paneRowsFirst(
    [...agentRows.map((row) => row.agent), ...resultRows.map((row) => row.entry.agent)],
    paneAgent,
    (agent) => agent
  )
}
