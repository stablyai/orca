import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useCallback, useMemo, useEffect, useState } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useShallow } from '@/store/shallow'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { runtimeWorkerKeys } from './thread-inventory-changes'
import { closedThread } from './closed-thread'
import {
  closedDeadline,
  completionDeadline,
  inheritProjectedDone,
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
    let next = changed ? keys : new Set<string>()
    for (const key of changed ?? statuses.keys()) {
      const worker = Boolean(statuses.get(key)?.orchestration)
      if (worker === next.has(key)) {
        continue
      }
      if (next === keys) {
        next = new Set(keys)
      }
      if (worker) {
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

const NO_DISMISSED: AppState['dismissedThreadByPaneKey'] = {}
const NO_KEYS = new Set<string>()

/** Keys of dismissed threads whose agent may still run in an open pane. */
function useDismissedThreads(
  { tabsByWorktree, ptyIdsByTabId }: Store,
  enabled: boolean
): ReadonlySet<string> {
  const dismissed = useAppStoreKeyWhen(
    enabled,
    'dismissedThreadByPaneKey',
    (threads) => threads,
    NO_DISMISSED
  )
  const selectOpen = useCallback(
    (layouts: AppState['terminalLayoutsByTabId']) => {
      const owners = getTerminalTabOwners(tabsByWorktree)
      const open = new Set<string>()
      for (const [paneKey, thread] of Object.entries(dismissed)) {
        const pane = parseAgentStatusPaneIdentity(paneKey)
        if (!pane || !owners.has(pane.tabId) || !tabHasLivePty(ptyIdsByTabId, pane.tabId)) {
          continue
        }
        const root = layouts[pane.tabId]?.root
        if (!root || collectLeafIds(root).includes(pane.paneId)) {
          open.add(thread)
        }
      }
      return open
    },
    [dismissed, tabsByWorktree, ptyIdsByTabId]
  )
  return useAppStoreKeyWhen(
    Object.keys(dismissed).length > 0,
    'terminalLayoutsByTabId',
    useShallow(selectOpen),
    NO_KEYS
  )
}

export function useClosedThreads(
  rows: ReadonlyMap<string, SavedThread>,
  visibleKeys: Set<string>,
  workerKeys: Set<string>,
  store: Store,
  isBot: (worktree: Worktree) => boolean,
  keepOpenThreads: boolean
) {
  const visible = useShallow(stableSet)(visibleKeys)
  const excluded = useShallow(stableSet)(workerKeys)
  const { agentStatusByPaneKey, runtimeAgentOrchestrationByPaneKey, repos, getKnownWorktreeById } =
    store
  const runtimeWorkers = useShallow(runtimeWorkerKeys)(runtimeAgentOrchestrationByPaneKey)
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
  const dismissed = useDismissedThreads(store, keepOpenThreads)
  const eligible = useMemo(() => {
    const candidates: { row: SavedThread; worktree: Worktree; deadline: number }[] = []
    const removed: string[] = []
    for (const row of rows.values()) {
      if (row.deleted || visible.has(row.key) || (row.tabOnly && !row.pendingClose)) {
        continue
      }
      if (excluded.has(row.key)) {
        removed.push(row.key)
        continue
      }
      if (runtimeWorkers.has(row.pane) || hidden.has(row.pane) || dismissed.has(row.key)) {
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
  }, [rows, visible, excluded, runtimeWorkers, hidden, catalog, isBot, dismissed])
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
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one timer that schedule() re-arms.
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
      const record = deadline <= due ? { ...row, done: true, completionAt: deadline } : row
      // A protected pane may only be out of reach, so its Done is not saved: it returns as it was.
      if (completionDeadline(row) <= due) {
        updates.push(record)
      } else if (record !== row) {
        inheritProjectedDone(row, record)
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
