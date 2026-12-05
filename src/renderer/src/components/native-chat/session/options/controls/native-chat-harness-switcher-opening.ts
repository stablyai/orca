import { useState } from 'react'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'

/** The shown agent's models are not read yet, so its list would show only stand-in rows. */
export function catalogUnread(entry: AgentPickerEntry | null): boolean {
  return entry !== null && (entry.catalogRead === undefined || entry.catalogRead === 'pending')
}

/**
 * Whether the live chat lists its session's own models: its catalog isn't usable yet (agents
 * loading or a CLI update running, models unread, built-in stand-ins, or none).
 */
export function opensOnSessionList(pending: boolean, entry: AgentPickerEntry | null): boolean {
  return (
    pending ||
    !entry ||
    catalogUnread(entry) ||
    entry.catalog.origin === 'unknown' ||
    !listsModels(entry)
  )
}

// Why per entry: the switcher checks this each render, and projecting a wide catalog is costly.
const modelsListed = new WeakMap<AgentPickerEntry, boolean>()
const listsModels = (entry: AgentPickerEntry): boolean => {
  let listed = modelsListed.get(entry)
  if (listed === undefined) {
    listed = agentPickerModels(entry).length > 0
    modelsListed.set(entry, listed)
  }
  return listed
}

/** The search query shared by a pane's input and the rail; a pane change clears it with the input. */
export function usePaneSearchQuery(pane: string | null): [string, (query: string) => void] {
  const [query, setQuery] = useState('')
  const [queryPane, setQueryPane] = useState(pane)
  if (queryPane !== pane) {
    setQueryPane(pane)
    setQuery('')
  }
  return [query, setQuery]
}
