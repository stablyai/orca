import { useMemo, useState } from 'react'
import type { GitHubProjectSortDirection } from '#shared/github/projects/project-types'
import { isPlainRecord } from '#shared/validation/plain-record'

// A header sort never changes the view on GitHub, so it stays on this device like column widths do.
const STORAGE_KEY = 'orca.githubProject.sortOverride'

export type SortOverride = { fieldId: string; direction: GitHubProjectSortDirection }

function isSortOverride(value: unknown): value is SortOverride {
  return (
    isPlainRecord(value) &&
    typeof value.fieldId === 'string' &&
    (value.direction === 'ASC' || value.direction === 'DESC')
  )
}

function readMap(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    return isPlainRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function loadSortOverride(scopeKey: string): SortOverride | null {
  const stored = readMap()[scopeKey]
  return isSortOverride(stored) ? stored : null
}

function saveSortOverride(scopeKey: string, sort: SortOverride | null): void {
  const map = readMap()
  if (sort) {
    map[scopeKey] = sort
  } else {
    delete map[scopeKey]
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // localStorage may be disabled — the sort just won't persist this session.
  }
}

export function useSortOverride(scopeKey: string): {
  sortOverride: SortOverride | null
  setSortOverride: (next: SortOverride | null) => void
} {
  const persisted = useMemo(() => loadSortOverride(scopeKey), [scopeKey])
  const [sortByScope, setSortByScope] = useState<
    Readonly<Record<string, SortOverride | null | undefined>>
  >({})
  const current = sortByScope[scopeKey]

  return {
    // null means cleared in this session, so only undefined falls back to the saved sort.
    sortOverride: current === undefined ? persisted : current,
    setSortOverride: (next) => {
      setSortByScope((previous) => ({ ...previous, [scopeKey]: next }))
      saveSortOverride(scopeKey, next)
    }
  }
}
