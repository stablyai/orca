import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useMemo, useEffect, useState } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import { useShallow } from '@/store/shallow'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { runtimeWorkerKeys } from './thread-inventory-changes'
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

const NO_OPEN = new Set<string>()

type SavedPane = { row: SavedThread; paneId: string }

function createOpenPaneSelector(byTab: ReadonlyMap<string, SavedPane[]>) {
  let previous:
    | {
        layouts: AppState['terminalLayoutsByTabId']
        tabs: Store['tabsByWorktree']
        ptys: Store['ptyIdsByTabId']
      }
    | undefined
  let open = NO_OPEN
  return (
    layouts: AppState['terminalLayoutsByTabId'],
    tabs: Store['tabsByWorktree'],
    ptys: Store['ptyIdsByTabId']
  ) => {
    const before = previous
    if (before && layouts === before.layouts && tabs === before.tabs && ptys === before.ptys) {
      return open
    }
    previous = { layouts, tabs, ptys }
    let changed: Set<string> | undefined
    if (before) {
      const owners = readTabMapChanges(tabs, before.tabs)
      const connections = readRecordChanges(ptys, before.ptys)
      const panes = readRecordChanges(layouts, before.layouts)
      if (
        owners?.kind !== 'full-resync' &&
        connections?.kind !== 'full-resync' &&
        panes?.kind !== 'full-resync'
      ) {
        changed = new Set(owners?.tabIds)
        connections?.keys.forEach((id) => changed?.add(id))
        panes?.keys.forEach((id) => changed?.add(id))
      }
    }
    const owners = getTerminalTabOwners(tabs)
    let next = changed ? open : new Set<string>()
    for (const id of changed ?? owners.keys()) {
      const group = byTab.get(id)
      if (!group) {
        continue
      }
      const workspace = owners.get(id)
      const layout = layouts[id]
      const leaves = layout?.root ? collectLeafIds(layout.root) : null
      for (const { row, paneId } of group) {
        const present =
          row.workspace === workspace &&
          (leaves
            ? leaves.includes(paneId) || paneId in (layout.ptyIdsByLeafId ?? {})
            : (ptys[id]?.length ?? 0) > 0 || !(id in ptys))
        if (next.has(row.key) !== present) {
          if (next === open) {
            next = new Set(open)
          }
          if (present) {
            next.add(row.key)
          } else {
            next.delete(row.key)
          }
        }
      }
    }
    open = next
    return open
  }
}

function useOpenSavedPanes(rows: ReadonlyMap<string, SavedThread>, store: Store) {
  const byTab = useMemo(() => {
    const index = new Map<string, SavedPane[]>()
    for (const row of rows.values()) {
      const pane = !row.deleted && !row.chat && parseAgentStatusPaneIdentity(row.pane)
      if (!pane) {
        continue
      }
      const group = index.get(pane.tabId) ?? []
      group.push({ row, paneId: pane.paneId })
      index.set(pane.tabId, group)
    }
    return index
  }, [rows])
  const { tabsByWorktree, ptyIdsByTabId } = store
  const selectOpen = useMemo(() => createOpenPaneSelector(byTab), [byTab])
  return useAppStoreKeyWhen(
    byTab.size > 0,
    'terminalLayoutsByTabId',
    (layouts) => selectOpen(layouts, tabsByWorktree, ptyIdsByTabId),
    NO_OPEN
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
  const openPanes = useShallow(stableSet)(useOpenSavedPanes(rows, store))
  const eligible = useMemo(() => {
    const candidates: { row: SavedThread; worktree: Worktree; deadline: number }[] = []
    const removed: string[] = []
    for (const row of rows.values()) {
      if (row.deleted || visible.has(row.key)) {
        continue
      }
      if (excluded.has(row.key)) {
        removed.push(row.key)
        continue
      }
      if (
        runtimeWorkers.has(row.pane) ||
        hidden.has(row.pane) ||
        // Dismissing a terminal agent drops its live status while its tab stays open; never list it as closed.
        openPanes.has(row.key)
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
  }, [rows, visible, excluded, runtimeWorkers, hidden, catalog, isBot, openPanes])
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
