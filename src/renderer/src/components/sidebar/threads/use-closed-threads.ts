import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { layoutFrameWorkspace } from '@/runtime/workspace-layout/frames/layout-frame-workspaces'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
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

/** A run whose mark left with its tab is over; until its computer lists its tabs, that is unknown. */
function isClosedRun(row: SavedThread) {
  const host = parseExecutionHostId(row.host)
  const layout =
    host?.kind === 'runtime'
      ? serverLayoutApplyRoute(host.environmentId, row.workspace)?.serverLayout?.()
      : layoutFrameWorkspace(row.workspace)
  const pane = row.chat ?? parsePaneKey(row.pane)?.leafId
  return layout !== undefined && !layout?.tabs.some((tab) => tab.automationRun?.pane === pane)
}

const noRuns = new Set<string>()
const skipTabs = () => () => {}
const subscribeTabs = (changed: () => void) =>
  subscribeAppStoreKeys(['unifiedTabsByWorktree'], changed)

function useClosedRuns(rows: ReadonlyMap<string, SavedThread>, visible: ReadonlySet<string>) {
  const runs = useMemo(
    () =>
      [...rows.values()].filter(
        (row) => row.automationRun === 'running' && !row.pendingClose && !visible.has(row.key)
      ),
    [rows, visible]
  )
  const read = useShallow(() =>
    runs.length ? new Set(runs.filter(isClosedRun).map((row) => row.key)) : noRuns
  )
  // Layout frames are no store field; the tab one takes away is.
  return useSyncExternalStore(
    runs.length ? subscribeTabs : skipTabs,
    useCallback(() => read(undefined), [read])
  )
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
  const closedRuns = useClosedRuns(rows, visible)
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
    for (const saved of rows.values()) {
      const row = closedRuns.has(saved.key) ? { ...saved, automationRun: 'over' as const } : saved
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
      candidates.push({ row, worktree, deadline: closedDeadline(row) })
    }
    return { candidates, removed }
  }, [
    rows,
    closedRuns,
    visible,
    excluded,
    runtimeAgentOrchestrationByPaneKey,
    hidden,
    catalog,
    isBot
  ])
  // The last deadline passed, so a tick that settles nothing recomputes nothing.
  const due = eligible.candidates.reduce(
    (last, { deadline }) => (deadline <= now ? Math.max(last, deadline) : last),
    0
  )
  return useMemo(() => {
    const updates: SavedThread[] = []
    const records = new Map<string, SavedThread>()
    const threads: SidebarThread[] = []
    const doneThreads: SidebarThread[] = []
    for (const { row, worktree, deadline } of eligible.candidates) {
      const record =
        deadline <= due ? { ...row, done: true, completionAt: Math.max(due, row.at) } : row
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
