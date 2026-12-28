import { useMemo } from 'react'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import {
  archivedForWorktree,
  subscribeArchivedPanes,
  useUnifiedThreads
} from './unified-threads-store'

const NONE: ReadonlySet<string> = new Set()

export function useArchivedPanes(worktreeId: string): ReadonlySet<string> {
  const unified = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  const archived = useAppViewExternalStore(subscribeArchivedPanes, () =>
    archivedForWorktree(useUnifiedThreads.getState(), worktreeId)
  )
  return unified ? archived : NONE
}

/** The same array while nothing in it is archived. */
export function useUnarchivedAgentKeys(
  worktreeId: string,
  keys: readonly string[]
): readonly string[] {
  const archived = useArchivedPanes(worktreeId)
  return useMemo(
    () =>
      archived.size > 0 && keys.some((key) => archived.has(key))
        ? keys.filter((key) => !archived.has(key))
        : keys,
    [archived, keys]
  )
}

/** Drops archived rows with the agents they started; the same array while nothing is archived. */
export function withoutArchivedRows(
  rows: DashboardAgentRow[],
  archived: ReadonlySet<string>
): DashboardAgentRow[] {
  if (archived.size === 0 || !rows.some((row) => archived.has(row.paneKey))) {
    return rows
  }
  const parents = new Map(rows.map((row) => [row.paneKey, row.lineage?.parentPaneKey]))
  return rows.filter((row) => {
    const seen = new Set<string>()
    for (let key: string | undefined = row.paneKey; key && !seen.has(key); key = parents.get(key)) {
      if (archived.has(key)) {
        return false
      }
      seen.add(key)
    }
    return true
  })
}

export function useUnarchivedAgentRows(
  worktreeId: string,
  rows: DashboardAgentRow[]
): DashboardAgentRow[] {
  const archived = useArchivedPanes(worktreeId)
  return useMemo(() => withoutArchivedRows(rows, archived), [archived, rows])
}
