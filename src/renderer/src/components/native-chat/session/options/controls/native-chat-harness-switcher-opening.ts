import { useEffect, useState } from 'react'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'

/** The agents each picker last showed, so reopening shows them at once while fresh ones load. */
type LastShownEntries = { entries: AgentPickerEntry[]; scope: string }
const lastShownEntries = new Map<string, LastShownEntries>()
const MAX_LAST_SHOWN_ENTRY_SETS = 16
export function rememberLastShownEntries(
  key: string,
  entries: AgentPickerEntry[],
  /** The catalog scope (host pairing, runtime) the entries were read under. */
  scope: string
): void {
  lastShownEntries.delete(key)
  lastShownEntries.set(key, { entries, scope })
  if (lastShownEntries.size > MAX_LAST_SHOWN_ENTRY_SETS) {
    const oldest = lastShownEntries.keys().next().value
    if (oldest !== undefined) {
      lastShownEntries.delete(oldest)
    }
  }
}

/**
 * What the picker shows: the last agents (their models unread) while agents load, then the fresh
 * read, with the last models standing in only for agents still unread under the same catalog scope.
 */
export function withLastShownEntries(
  live: AgentPickerEntry[] | null,
  scope: string | null,
  last: LastShownEntries | undefined
): AgentPickerEntry[] {
  if (!live) {
    // Why without their models: the catalog scope isn't known yet, so a re-paired host's old ones never show.
    return (last?.entries ?? []).map((entry) => ({
      ...entry,
      catalog: { origin: 'unknown' },
      catalogRead: 'pending',
      // Its saved defaults too: a pick waits for the host's own rather than stage the old ones.
      structured: {},
      structuredDefaultsPending: true
    }))
  }
  if (!last || last.scope !== scope) {
    return live
  }
  return live.map((entry) => {
    const unread = entry.catalogRead === undefined || entry.catalogRead === 'pending'
    const shown = unread && last.entries.find((e) => e.agent === entry.agent)
    return shown && shown.catalogRead === 'settled'
      ? { ...entry, catalog: shown.catalog, catalogRead: shown.catalogRead }
      : entry
  })
}

export function lastShownEntriesFor(key: string): LastShownEntries | undefined {
  return lastShownEntries.get(key)
}

/** The shown agent's models are not read yet, so its list would show only stand-in rows. */
export function catalogUnread(entry: AgentPickerEntry | null): boolean {
  return entry !== null && (entry.catalogRead === undefined || entry.catalogRead === 'pending')
}

/**
 * Whether the live chat opens on its session's own models: its catalog isn't usable yet (agents
 * loading or a CLI update running, models unread, built-in stand-ins, or none). Kept for the open so
 * typed search survives.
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

/**
 * The live chat's list choice, made when its pane is shown and kept while it stays shown: a
 * return from another agent's pane chooses again rather than reuse that pane's choice.
 */
export function useSessionListChoice(
  pane: string | null,
  pending: boolean,
  entry: AgentPickerEntry | null,
  /** A query is typed: the catalog list keeps it until it clears. */
  typing = false
): boolean {
  const [choice, setChoice] = useState(() => ({
    pane,
    session: opensOnSessionList(pending, entry)
  }))
  if (choice.pane !== pane) {
    const next = { pane, session: opensOnSessionList(pending, entry) }
    setChoice(next)
    return next.session
  }
  // Once the pane shows the session list (an update noticed after opening too), it keeps it.
  if (!choice.session && pending && !typing) {
    setChoice({ pane, session: true })
    return true
  }
  return choice.session
}

/** Short enough to stay inside the open fade; a picker ready by then opens without a loading frame. */
const OPENING_HIDDEN_MS = 150
/** A catalog this slow shows its own status rather than holding the picker on the loading frame. */
const OPENING_LOADING_CAP_MS = 3000
export type HarnessSwitcherOpening = 'hidden' | 'loading' | 'ready'

/**
 * How the picker opens while its agents or the shown agent's models load: hidden through the fade,
 * then a fixed-size loading frame, never a stand-in list. Once ready it stays ready for this open.
 */
export function useHarnessSwitcherOpening(loading: boolean): HarnessSwitcherOpening {
  const [elapsed, setElapsed] = useState<'start' | 'shown' | 'capped'>('start')
  const [wasReady, setWasReady] = useState(!loading)
  if (!loading && !wasReady) {
    setWasReady(true)
  }
  useEffect(() => {
    const shown = setTimeout(() => setElapsed('shown'), OPENING_HIDDEN_MS)
    const capped = setTimeout(() => setElapsed('capped'), OPENING_LOADING_CAP_MS)
    return () => {
      clearTimeout(shown)
      clearTimeout(capped)
    }
  }, [])
  if (wasReady || !loading || elapsed === 'capped') {
    return 'ready'
  }
  return elapsed === 'start' ? 'hidden' : 'loading'
}

/** A value set as the picker opens that holds only while its first pane stays shown. */
export function usePaneLatch(pane: string | null, atOpen: boolean): boolean {
  const [latch, setLatch] = useState({ pane, on: atOpen })
  if (latch.on && latch.pane !== pane) {
    setLatch({ pane, on: false })
    return false
  }
  return latch.on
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

/**
 * The pane this open shows, and how the user changes it. A saved pick whose pane isn't ready at
 * open would leave nothing usable for seconds, so the open starts on the running agent's pane,
 * which always is; the pick stays (its footer shows) and is a rail click away.
 */
export function useOpeningPane<Agent extends string>(
  pickedPane: Agent | null,
  activeAgent: Agent | null,
  pending: boolean,
  entries: readonly AgentPickerEntry[],
  onSelectPane: (agent: Agent) => void
): [Agent | null, (agent: Agent) => boolean] {
  const [openOnLive] = useState(() => {
    const picked = entries.find((entry) => entry.agent === pickedPane) ?? null
    return pickedPane !== activeAgent && (pending || !picked || catalogUnread(picked))
  })
  const [browsed, setBrowsed] = useState(false)
  const pane = openOnLive && !browsed && activeAgent ? activeAgent : pickedPane
  // False for the pane already shown: no pick (a reopen showing the running agent keeps the saved one).
  const showPane = (agent: Agent) => {
    if (agent === pane) {
      return false
    }
    setBrowsed(true)
    onSelectPane(agent)
    return true
  }
  return [pane, showPane]
}
