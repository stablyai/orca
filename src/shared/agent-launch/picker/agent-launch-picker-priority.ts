import {
  agentPickerEntryWords,
  agentPickerIsLiteralTerm,
  agentPickerRawQueryTerms,
  pickerAgentWordScore,
  resolveQueryAgents
} from './agent-launch-picker-match'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry } from './agent-launch-picker'

/** Agents a query names first, then the active tab; the active tab leads when it matches the query itself. */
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
  if (paneMatches) {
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
