import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { create } from 'zustand'
import type { SidebarThread } from '../thread-record'
import type { ThreadRecords } from './thread-sort'

export type UnifiedThreadActions = {
  open: (thread: SidebarThread) => void
  archive: (paneKey: string, options?: { undoToast?: boolean }) => void
  restore: (paneKey: string) => void
  remove: (thread: SidebarThread) => void
}

export type UnifiedThreads = {
  projection: AgentStatusProjection | null
  layout: { marks: number; corners: number; statuses: number }
  present: (row: SidebarThread) => SidebarThread
  /** Null while the Unified sidebar is off, so every reader then sees today's rows. */
  actions: UnifiedThreadActions | null
  /** Panes of archived threads. A running thread is never in here. */
  archivedPanes: ReadonlyMap<string, ReadonlySet<string>>
  /** Panes with a saved record, so Archive applies to them. */
  threadPanes: ReadonlySet<string>
  /** Saved records by pane, for the times the list sorts by. */
  records: ThreadRecords
  /** Closed, unarchived threads by workspace host identity, newest first. */
  earlier: ReadonlyMap<string, readonly SidebarThread[]>
  /** Open threads that are not archived. */
  threads: readonly SidebarThread[]
  /** Closed threads that are not archived. */
  closed: readonly SidebarThread[]
  /** Terminals with no agent, while View options lists them. */
  terminals: readonly SidebarThread[]
  /** The same terminals by workspace host identity. */
  terminalsByWorkspace: ReadonlyMap<string, readonly SidebarThread[]>
  /** Archived threads, open or closed. */
  archived: readonly SidebarThread[]
}

export type CardThreads = {
  terminals: readonly SidebarThread[]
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
  threadPanes: new Set(),
  records: new Map(),
  earlier: new Map(),
  threads: [],
  closed: [],
  terminals: [],
  terminalsByWorkspace: new Map(),
  archived: []
}

export const useUnifiedThreads = create<UnifiedThreads>(() => NO_UNIFIED_THREADS)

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

export function currentThread(state: UnifiedThreads, row: SidebarThread): SidebarThread {
  return row.saved || row.plainTerminal
    ? row
    : state.present(openThreadIndex(state.threads).get(row.paneKey) ?? row)
}
