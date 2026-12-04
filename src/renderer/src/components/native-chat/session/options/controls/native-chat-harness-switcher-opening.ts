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
    agentPickerModels(entry).length === 0
  )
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
