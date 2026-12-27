import { useMemo } from 'react'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import { useShallow } from '@/store/shallow'
import type { SidebarThread } from './thread-record'

const empty: readonly SidebarThread[] = []

export function isHomeThread(thread: SidebarThread) {
  const groupId = projectGroupIdFromRepoId(thread.worktree.repoId)
  return groupId?.startsWith(THREAD_HOME_GROUP_PREFIX) ?? false
}

export function useVisibleThreads(showOnlyHomeThreads: boolean, rows = empty) {
  return useMemo(
    () => (showOnlyHomeThreads ? rows.filter(isHomeThread) : rows),
    [rows, showOnlyHomeThreads]
  )
}

function newest(a: SidebarThread, b: SidebarThread) {
  return b.latestTimestamp - a.latestTimestamp
}

function rank(closed: readonly SidebarThread[], timestamp: number) {
  let low = 0
  let high = closed.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (closed[mid].latestTimestamp > timestamp) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

// Keep virtualizer keys and measurements stable when a ping changes content but not order.
export function useThreadOrder(openRows: readonly SidebarThread[], savedRows = empty) {
  const live = useMemo(() => openRows.toSorted(newest), [openRows])
  const closed = useMemo(() => savedRows.toSorted(newest), [savedRows])
  const current = useMemo(() => new Map(live.map((row) => [row.paneKey, row])), [live])
  const keys = useShallow((rows: typeof live) => rows.map((row) => row.paneKey))(live)
  const ranks = useShallow((rows: typeof live) =>
    rows.map((row) => rank(closed, row.latestTimestamp))
  )(live)
  const rows = useMemo(() => {
    const ordered: (SidebarThread | string)[] = []
    let cursor = 0
    for (const [index, key] of keys.entries()) {
      while (cursor < ranks[index]) {
        ordered.push(closed[cursor++])
      }
      ordered.push(key)
    }
    while (cursor < closed.length) {
      ordered.push(closed[cursor++])
    }
    return ordered
  }, [closed, keys, ranks])
  return { rows, current }
}
