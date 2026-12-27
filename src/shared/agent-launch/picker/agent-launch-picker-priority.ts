import {
  agentPickerEntryWords,
  agentPickerIsLiteralTerm,
  pickerAgentWordScore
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
