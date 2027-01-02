import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { getExecutionHostIdFromWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { create } from 'zustand'
import { createContext, useSyncExternalStore } from 'react'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { SavedThread, SidebarThread } from '../thread-record'
import type { SnoozeCandidate } from '../snooze/snooze-candidate'
import type { SnoozeOrder } from '../snooze/snooze-order'
import type { ClosedChoices } from '../snooze/closed-choices'
import type { ThreadRecords } from './thread-sort'

export type UnifiedThreadActions = {
  open: (thread: SidebarThread) => void
  archive: (paneKey: string, options?: { undoToast?: boolean }) => void
  restore: (paneKey: string) => void
  remove: (thread: SidebarThread) => void
  /** Resolves true if saved without an intervening wake. */
  snooze: (thread: SidebarThread, until: number) => Promise<boolean>
  wake: (paneKey: string) => void
  workerParent?: (pane: string, dispatch: string, workspace: string) => string | undefined
  suppressNotification?: (
    pane: string,
    record: SavedThread,
    quiet: boolean,
    at: number,
    learned?: SavedThread['snoozedWorkers']
  ) => boolean
  undo?: (choice: SavedThread, before: SavedThread, reopen?: SidebarThread) => void
}

export type ThreadPaneState = 'open' | 'waiting' | 'closing'

export type UnifiedThreads = {
  projection: AgentStatusProjection | null
  layout: { marks: number; corners: number; statuses: number }
  present: (row: SidebarThread) => SidebarThread
  /** Null while the Unified sidebar is off, so every reader then sees today's rows. */
  actions: UnifiedThreadActions | null
  /** Panes of archived threads. A running thread is never in here. */
  archivedPanes: ReadonlyMap<string, ReadonlySet<string>>
  /** Worker requests and pending closes may have no live agent status. */
  threadPanes: ReadonlyMap<string, ThreadPaneState>
  /** Saved records by pane, for the times the list sorts by. */
  records: ThreadRecords & {
    openRecords?: ThreadRecords
    closedRecords?: { base: ReadonlyMap<string, SidebarThread>; choices: ClosedChoices }
  }
  /** Closed, unarchived threads by workspace host identity, newest first. */
  earlier: ReadonlyMap<string, readonly SidebarThread[]>
  /** Open threads that are not archived. */
  threads: readonly SidebarThread[]
  /** Reopenable closed threads, including those listed separately under Snoozed. */
  closed: readonly SidebarThread[]
  /** Terminals with no agent, while View options lists them. */
  terminals: readonly SidebarThread[]
  /** The same terminals by workspace host identity. */
  terminalsByWorkspace: ReadonlyMap<string, readonly SidebarThread[]>
  closedSnoozes: SnoozeOrder
  /** Open snoozes, soonest to wake first. */
  snoozed: readonly Pick<SnoozeCandidate, 'thread' | 'until'>[]
  snoozedPanes: ReadonlySet<string>
  /** Archived threads, open or closed. */
  archived: readonly SidebarThread[]
}

export type CardThreads = {
  terminals: readonly SidebarThread[]
  /** Every open tab of a thread without a project, when no agent speaks for it. */
  tabs: readonly Tab[]
  /** Nobody named the thread, so each tab gets a card instead of a row under a title. */
  replacesTitle: boolean
  /** Closed threads, only on the card of the workspace you are in. */
  earlier: readonly SidebarThread[]
  /** How the card draws the agents above these rows; the summary panel insets its rows. */
  agents: 'none' | 'list' | 'panel'
}

export const NO_UNIFIED_THREADS: UnifiedThreads = {
  projection: null,
  layout: { marks: 0, corners: 0, statuses: 0 },
  present: (row) => row,
  actions: null,
  archivedPanes: new Map(),
  threadPanes: new Map(),
  records: new Map(),
  earlier: new Map(),
  threads: [],
  closed: [],
  terminals: [],
  terminalsByWorkspace: new Map(),
  closedSnoozes: null,
  snoozed: [],
  snoozedPanes: new Set(),
  archived: []
}

export const useUnifiedThreads = create<UnifiedThreads>(() => NO_UNIFIED_THREADS)

export const getUnifiedThreadRecords = (): UnifiedThreads['records'] =>
  useUnifiedThreads.getState().records

export const ThreadRowsVisible = createContext(true)

// One upstream check per field group, independent of the number of mounted cards.
function threadChanges(...keys: (keyof UnifiedThreads)[]) {
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  return (listener: () => void) => {
    listeners.add(listener)
    stop ??= useUnifiedThreads.subscribe((next, previous) => {
      if (keys.some((key) => next[key] !== previous[key])) {
        for (const notify of listeners) {
          notify()
        }
      }
    })
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        stop?.()
        stop = undefined
      }
    }
  }
}

export const subscribeArchivedPanes = threadChanges('archivedPanes')
export const subscribeArchiveTargets = threadChanges('threadPanes', 'actions', 'projection')
export const subscribeCardTerminals = threadChanges('terminalsByWorkspace')
export const subscribeEarlierThreads = threadChanges('earlier')
const subscribeActions = threadChanges('actions')
const readActions = () => useUnifiedThreads.getState().actions

export function useUnifiedThreadActions() {
  return useSyncExternalStore(subscribeActions, readActions)
}

type Present = UnifiedThreads['present']
const rowChanges = new WeakMap<Present, { previous: WeakRef<Present>; keys: string[] }>()

export function recordThreadChanges(
  previous: Present,
  next: Present,
  rows: readonly SidebarThread[]
) {
  rowChanges.set(next, { previous: new WeakRef(previous), keys: rows.map((row) => row.paneKey) })
}

export function changedThreadKeys(previous: Present, next: Present) {
  const changes = rowChanges.get(next)
  return changes?.previous.deref() === previous ? changes.keys : undefined
}

const rowListeners = new Map<string, Set<() => void>>()
let stopRows: (() => void) | undefined

function changedRowKeys(next: UnifiedThreads, previous: UnifiedThreads) {
  if (
    next.threads !== previous.threads ||
    next.threadPanes !== previous.threadPanes ||
    next.projection !== previous.projection
  ) {
    return undefined
  }
  if (next.present !== previous.present) {
    return next.records === previous.records
      ? changedThreadKeys(previous.present, next.present)
      : undefined
  }
  if (next.records === previous.records) {
    return []
  }
  return changedClosedRecords(previous.records, next.records)?.map((row) => `history:${row.key}`)
}

export function changedClosedRecords(
  previous: UnifiedThreads['records'],
  next: UnifiedThreads['records']
) {
  const before = previous.closedRecords
  const after = next.closedRecords
  return before && after && before.base === after.base && previous.openRecords === next.openRecords
    ? after.choices.changesSince(before.choices)
    : undefined
}

function notifyRows(next: UnifiedThreads, previous: UnifiedThreads) {
  const keys = changedRowKeys(next, previous)
  if (keys) {
    for (const key of keys) {
      rowListeners.get(key)?.forEach((notify) => notify())
    }
    return
  }
  // A skipped render or membership change invalidates the single-step delta.
  for (const listeners of rowListeners.values()) {
    listeners.forEach((notify) => notify())
  }
}

export function subscribeThreadRow(key: string, listener: () => void) {
  const listeners = rowListeners.get(key) ?? new Set<() => void>()
  listeners.add(listener)
  rowListeners.set(key, listeners)
  stopRows ??= useUnifiedThreads.subscribe(notifyRows)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      rowListeners.delete(key)
    }
    if (!rowListeners.size) {
      stopRows?.()
      stopRows = undefined
    }
  }
}

const emptyPanes: ReadonlySet<string> = new Set()
export function archivedForWorktree(
  state: UnifiedThreads,
  worktreeId: string
): ReadonlySet<string> {
  return state.archivedPanes.get(worktreeId) ?? emptyPanes
}

const openIndexes = new WeakMap<readonly SidebarThread[], ReadonlyMap<string, SidebarThread>>()

export function openThreadIndex(threads: readonly SidebarThread[]) {
  let index = openIndexes.get(threads)
  if (!index) {
    index = new Map(threads.map((thread) => [thread.paneKey, thread]))
    openIndexes.set(threads, index)
  }
  return index
}

/** The thread under the host its row is listed on; a server paired both ways can stamp the tab with another. */
export function inWorkspaceOf(
  thread: SidebarThread,
  { worktree, repo }: Pick<SidebarThread, 'worktree' | 'repo'>
): SidebarThread {
  return thread.worktree.hostId === worktree.hostId ? thread : { ...thread, worktree, repo }
}

export function currentThread(state: UnifiedThreads, row: SidebarThread): SidebarThread {
  return row.saved || row.plainTerminal
    ? row
    : state.present(openThreadIndex(state.threads).get(row.paneKey) ?? row)
}

/** The card a closed thread is listed on. A thread without a project has a folder of its own, whose card
 *  goes with its last tab, so any such card of that computer lists it. */
export function earlierCardKey(identity: string, repoId: string): string {
  return isThreadHomeWorktree({ repoId })
    ? `${getExecutionHostIdFromWorktreeHostIdentity(identity)}\0${repoId}`
    : identity
}
