import { useState } from 'react'
import type { TaskListEntry } from '../mobile-tasks-project-workspace-types'

/** The list as it is now, less the rows that turned up above ones already shown. */
function steadyEntries(
  shown: readonly TaskListEntry[],
  next: readonly TaskListEntry[],
  admitted: ReadonlySet<string>
): TaskListEntry[] {
  const known = new Set(shown.map(({ key }) => key))
  const lastKnown = next.findLastIndex(({ key }) => known.has(key))
  return next.filter(({ key }, index) => index > lastKnown || known.has(key) || admitted.has(key))
}

/** The shown rows exactly where they are, with what changed in them, and the new rows below them. */
function untouchedEntries(
  shown: readonly TaskListEntry[],
  next: readonly TaskListEntry[]
): TaskListEntry[] {
  const latest = new Map(next.map((entry) => [entry.key, entry]))
  const known = new Set(shown.map(({ key }) => key))
  const lastKnown = next.findLastIndex(({ key }) => known.has(key))
  return [...shown.map((entry) => latest.get(entry.key) ?? entry), ...next.slice(lastKnown + 1)]
}

function newGitHubEntries(
  previous: readonly TaskListEntry[],
  next: readonly TaskListEntry[]
): Set<string> {
  const seen = new Set(previous.map(({ key }) => key))
  const admitted = new Set<string>()
  let sectionKey: string | null = null
  for (const entry of next) {
    if (entry.type === 'section') {
      sectionKey = entry.key
      continue
    }
    if (!seen.has(entry.key) && entry.item.provider === 'github') {
      admitted.add(entry.key)
      if (sectionKey !== null) {
        admitted.add(sectionKey)
        sectionKey = null
      }
    }
  }
  return admitted
}

const NONE_ADMITTED: ReadonlySet<string> = new Set()

type SteadyEntriesOptions = {
  /** A requested GitHub page is in flight, so newly added GitHub rows belong in the list. */
  admitGitHubPage?: boolean
  /** Loaded GitHub pages for this list; an increase past page 1 also signals a requested page landed. */
  githubPageCount?: number
}

/**
 * While someone is reading down the list, rows a slow source or a re-read brings in above wait until
 * they are back at the top; what changed, loaded below, or came from a requested page shows at once.
 * Nothing moves while the list is `touched`.
 */
export function useSteadyEntries(
  entries: TaskListEntry[],
  { scrolled, touched }: { scrolled: boolean; touched: boolean },
  options?: SteadyEntriesOptions
): TaskListEntry[] {
  const admitGitHubPage = options?.admitGitHubPage ?? false
  const githubPageCount = options?.githubPageCount ?? 0
  const [held, setHeld] = useState({
    scrolled,
    touched,
    admitGitHubPage,
    githubPageCount,
    admitted: NONE_ADMITTED,
    source: entries,
    entries
  })
  if (
    held.source === entries &&
    held.scrolled === scrolled &&
    held.touched === touched &&
    held.admitGitHubPage === admitGitHubPage &&
    held.githubPageCount === githubPageCount
  ) {
    return held.entries
  }
  const pageLanded =
    held.admitGitHubPage || (githubPageCount > 1 && githubPageCount > held.githubPageCount)
  const admitted = pageLanded
    ? new Set([...held.admitted, ...newGitHubEntries(held.source, entries)])
    : held.admitted
  const steady =
    held.source === entries && held.scrolled === scrolled && held.touched === touched
      ? held.entries
      : touched
        ? untouchedEntries(held.entries, entries)
        : scrolled
          ? steadyEntries(held.entries, entries, admitted)
          : entries
  setHeld({
    scrolled,
    touched,
    admitGitHubPage,
    githubPageCount,
    // A page that lands under a finger is let in once it lifts.
    admitted: touched ? admitted : NONE_ADMITTED,
    source: entries,
    entries: steady
  })
  return steady
}
