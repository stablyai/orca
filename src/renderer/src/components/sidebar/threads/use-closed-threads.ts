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

function createWorkerPaneSelector() {
  let previous: Store['agentStatusByPaneKey'] | undefined
  let cursor = 0
  let keys = new Set<string>()
  return (statuses: Store['agentStatusByPaneKey']) => {
    const changed =
      previous && statuses.sharesOwner(previous) && !statuses.replacementCount
        ? statuses.projection.changesSince(cursor)
        : null
    const next = changed ? new Set(keys) : new Set<string>()
    for (const key of changed ?? statuses.keys()) {
      if (statuses.get(key)?.orchestration) {
        next.add(key)
      } else {
        next.delete(key)
      }
    }
    previous = statuses
    cursor = statuses.projection.changeCursor()
    keys = next
    return next
  }
}

export function useClosedThreads(
  rows: ReadonlyMap<string, SavedThread>,
  visibleKeys: Set<string>,
  workerKeys: Set<string>,
  store: Store,
  isBot: (worktree: Worktree) => boolean,
  now: number
) {
  const visible = useShallow(stableSet)(visibleKeys)
  const excluded = useShallow(stableSet)(workerKeys)
  const { agentStatusByPaneKey, runtimeAgentOrchestrationByPaneKey, repos, getKnownWorktreeById } =
    store
  const workerPanes = useMemo(() => createWorkerPaneSelector(), [])
  const hidden = useShallow(workerPanes)(agentStatusByPaneKey)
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
    const removed: string[] = []
    for (const row of rows.values()) {
      if (row.deleted || visible.has(row.key)) {
        continue
      }
      if (excluded.has(row.key)) {
        removed.push(row.key)
        continue
      }
      if (runtimeAgentOrchestrationByPaneKey[row.pane] || hidden.has(row.pane)) {
        continue
      }
      const worktree = catalog.getKnownWorktreeById(row.workspace, row.host)
      if (
        !worktree ||
        worktree.isArchived ||
        worktree.botOwner ||
        worktree.orchestrationProvenance ||
        isBot(worktree)
      ) {
        continue
      }
      deadline = Math.min(deadline, completionDeadline(row))
      candidates.push({ row, worktree })
    }
    return { candidates, deadline, removed }
  }, [rows, visible, excluded, runtimeAgentOrchestrationByPaneKey, hidden, catalog, isBot])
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
    const newest = (a: SidebarThread, b: SidebarThread) => b.latestTimestamp - a.latestTimestamp
    return {
      records,
      updates,
      removed: eligible.removed,
      threads: threads.sort(newest),
      doneThreads: doneThreads.sort(newest)
    }
  }, [eligible, catalog, due])
}
