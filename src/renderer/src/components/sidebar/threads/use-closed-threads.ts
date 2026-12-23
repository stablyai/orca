import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import {
  closedThread,
  completionDeadline,
  settleInactive,
  type SavedThread,
  type SidebarThread
} from './thread-record'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

type Store = ActivityThreadSnapshot['storeData']
const stableSet = (keys: Set<string>) => keys

export function useClosedThreads(
  rows: ReadonlyMap<string, SavedThread>,
  visibleKeys: Set<string>,
  store: Store,
  now: number
) {
  const visible = useShallow(stableSet)(visibleKeys)
  const { repos, getKnownWorktreeById } = store
  const worktreesByRepo = selectWorktreesByRepo(store)
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(store)
  const folderWorkspaces = selectFolderWorkspaces(store)
  // getKnownWorktreeById reads the current catalog through a stable function.
  const catalog = useMemo(
    () => ({
      repos,
      getKnownWorktreeById,
      worktrees: worktreesByRepo,
      detected: detectedWorktreesByRepo,
      folders: folderWorkspaces,
      groups: store.projectGroups,
      floating: store.floatingWorkspacePath
    }),
    [
      repos,
      getKnownWorktreeById,
      worktreesByRepo,
      detectedWorktreesByRepo,
      folderWorkspaces,
      store.projectGroups,
      store.floatingWorkspacePath
    ]
  )
  const eligible = useMemo(() => {
    const candidates: { row: SavedThread; worktree: Worktree }[] = []
    let deadline = Infinity
    for (const row of rows.values()) {
      if (row.deleted || visible.has(row.key)) {
        continue
      }
      const worktree = catalog.getKnownWorktreeById(row.workspace, row.host)
      if (!worktree || worktree.isArchived) {
        continue
      }
      deadline = Math.min(deadline, completionDeadline(row))
      candidates.push({ row, worktree })
    }
    return { candidates, deadline }
  }, [rows, visible, catalog])
  const due = now >= eligible.deadline ? now : 0
  return useMemo(() => {
    const updates: SavedThread[] = []
    const records = new Map<string, SavedThread>()
    const threads: SidebarThread[] = []
    const doneThreads: SidebarThread[] = []
    for (const { row, worktree } of eligible.candidates) {
      const record = settleInactive(row, due)
      if (record !== row) {
        updates.push(record)
      }
      const closed = closedThread(record, worktree, catalog)
      records.set(closed.paneKey, record)
      const list = record.done || record.archived ? doneThreads : threads
      list.push(closed)
    }
    return {
      records,
      updates,
      threads,
      doneThreads
    }
  }, [eligible, catalog, due])
}
