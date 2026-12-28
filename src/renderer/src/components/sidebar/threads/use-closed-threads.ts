import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useMemo, useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useShallow } from '@/store/shallow'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { closedThread } from './closed-thread'
import {
  closedDeadline,
  completionDeadline,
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

function isOpenTerminalPane(
  row: SavedThread,
  owners: ReadonlyMap<string, string>,
  ptyIdsByTabId: Store['ptyIdsByTabId'],
  layouts: AppState['terminalLayoutsByTabId']
): boolean {
  if (row.chat) {
    return false
  }
  const parsed = parseAgentStatusPaneIdentity(row.pane)
  if (!parsed || owners.get(parsed.tabId) !== row.workspace) {
    return false
  }
  const layout = layouts[parsed.tabId]
  if (!layout?.root) {
    return (ptyIdsByTabId[parsed.tabId]?.length ?? 0) > 0 || !(parsed.tabId in ptyIdsByTabId)
  }
  return (
    collectLeafIds(layout.root).includes(parsed.paneId) ||
    parsed.paneId in (layout.ptyIdsByLeafId ?? {})
  )
}

export function useClosedThreads(
  rows: ReadonlyMap<string, SavedThread>,
  visibleKeys: Set<string>,
  workerKeys: Set<string>,
  store: Store,
  isBot: (worktree: Worktree) => boolean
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
    const candidates: { row: SavedThread; worktree: Worktree; deadline: number }[] = []
    const removed: string[] = []
    const openTerminalTabs = getTerminalTabOwners(store.tabsByWorktree)
    const terminalLayouts = useAppStore.getState().terminalLayoutsByTabId
    for (const row of rows.values()) {
      if (row.deleted || visible.has(row.key)) {
        continue
      }
      if (excluded.has(row.key)) {
        removed.push(row.key)
        continue
      }
      if (
        runtimeAgentOrchestrationByPaneKey[row.pane] ||
        hidden.has(row.pane) ||
        // Dismissing a terminal agent drops its live status while its tab stays open; never list it as closed.
        isOpenTerminalPane(row, openTerminalTabs, store.ptyIdsByTabId, terminalLayouts)
      ) {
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
      candidates.push({ row, worktree, deadline: closedDeadline(row) })
    }
    return { candidates, removed }
  }, [
    rows,
    visible,
    excluded,
    runtimeAgentOrchestrationByPaneKey,
    hidden,
    catalog,
    isBot,
    store.tabsByWorktree,
    store.ptyIdsByTabId
  ])
  const [now, setNow] = useState(Date.now)
  const { due, next } = useMemo(() => {
    let due = 0
    let next = Infinity
    for (const { deadline } of eligible.candidates) {
      if (deadline <= now) {
        due = Math.max(due, deadline)
      } else {
        next = Math.min(next, deadline)
      }
    }
    return { due, next }
  }, [eligible, now])
  useEffect(() => {
    if (!Number.isFinite(next)) {
      return
    }
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      if (document.hidden) {
        return
      }
      const current = Date.now()
      if (current >= next) {
        setNow(current)
      } else {
        // Batch nearby expirations at the previous minute granularity.
        const wakeAt = Math.ceil(next / 60_000) * 60_000
        timer = window.setTimeout(schedule, Math.min(wakeAt - current, 2_147_483_647))
      }
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('focus', schedule)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('focus', schedule)
    }
  }, [next])
  return useMemo(() => {
    const updates: SavedThread[] = []
    const records = new Map<string, SavedThread>()
    const threads: SidebarThread[] = []
    const doneThreads: SidebarThread[] = []
    for (const { row, worktree, deadline } of eligible.candidates) {
      const record = deadline <= due ? { ...row, done: true, completionAt: due } : row
      // A protected pane may only be out of reach, so its Done is not saved: it returns as it was.
      if (completionDeadline(row) <= due) {
        updates.push(record)
      }
      const closed = closedThread(row, worktree, catalog)
      records.set(closed.paneKey, record)
      const list = record.done || record.archived ? doneThreads : threads
      list.push(closed)
    }
    return {
      records,
      updates,
      removed: eligible.removed,
      threads,
      doneThreads
    }
  }, [eligible, catalog, due])
}
