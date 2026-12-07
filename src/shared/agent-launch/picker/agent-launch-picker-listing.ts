import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry } from './agent-launch-picker'
import { agentMenuRowReady } from './agent-launch-picker-rows'
import { filterAgentPickerEntries } from './agent-launch-picker-search'

/**
 * Unsearched, a picker lists only agents the host launches as it is now, so the many it lacks
 * never flood it; a query finds any agent by name. `kept` is the agent in use, which stays, and a
 * host with none ready lists them all, so a first agent is findable.
 */
export function listAgentPickerEntries(
  entries: readonly AgentPickerEntry[],
  query: string,
  kept?: TuiAgent
): AgentPickerEntry[] {
  const matched = filterAgentPickerEntries(entries, query)
  if (query.trim()) {
    return matched
  }
  const ready = (entry: AgentPickerEntry) => entry.rows.some(agentMenuRowReady)
  return matched.some(ready)
    ? matched.filter((entry) => ready(entry) || entry.agent === kept)
    : matched
}
