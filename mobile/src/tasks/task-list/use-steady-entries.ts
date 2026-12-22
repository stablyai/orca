import { useState } from 'react'
import type { TaskListEntry } from '../mobile-tasks-project-workspace-types'

/** The list as it is now, less the rows that turned up above ones already shown. */
export function steadyEntries(
  shown: readonly TaskListEntry[],
  next: readonly TaskListEntry[]
): TaskListEntry[] {
  const known = new Set(shown.map(({ key }) => key))
  const lastKnown = next.findLastIndex(({ key }) => known.has(key))
  return next.filter(({ key }, index) => index > lastKnown || known.has(key))
}

/**
 * While someone is reading down the list, rows a slow source or a re-read brings in above wait until
 * they are back at the top; what changed or loaded below shows at once.
 */
export function useSteadyEntries(
  entries: TaskListEntry[],
  list: { id: string; scrolled: boolean }
): TaskListEntry[] {
  const { id, scrolled } = list
  const [held, setHeld] = useState({ id, scrolled, source: entries, entries })
  if (held.source === entries && held.id === id && held.scrolled === scrolled) {
    return held.entries
  }
  const steady = scrolled && held.id === id && held.entries.length > 0
  const current = {
    id,
    scrolled,
    source: entries,
    entries: steady ? steadyEntries(held.entries, entries) : entries
  }
  setHeld(current)
  return current.entries
}
