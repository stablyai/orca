import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { compareCodePoints } from '#shared/sidebar-list/sorting/text-order'
import type { SavedThread, SidebarThread } from '../thread-record'

export type ThreadRecords = Pick<ReadonlyMap<string, SavedThread>, 'get'> & { hasWoke?: boolean }
type ThreadTime = (thread: SidebarThread) => number

export function threadSortTime(
  groupBy: UnifiedSidebarView['threadGroupBy'],
  records: ThreadRecords,
  present?: (thread: SidebarThread) => SidebarThread
): ThreadTime {
  // Under headings a thread keeps the place of your last message; only the plain list lifts one that returns.
  const promoteReturns = groupBy === 'none'
  return (thread) => {
    const record = records.get(thread.paneKey) ?? thread.saved
    // Reopening a thread makes a new tab, which is not a message.
    const opened = Math.min(thread.tab.createdAt, record?.at ?? Infinity)
    const sent = record?.sentAt || record?.turn || opened || thread.latestTimestamp
    if (!promoteReturns) {
      return sent
    }
    const returned =
      record?.snoozeChangedAt === undefined ? sent : Math.max(sent, record.reopenedAt ?? 0)
    const state = (present ? present(thread) : thread).currentAgentState
    if (
      state &&
      state !== 'blocked' &&
      state !== 'waiting' &&
      thread.waitingWorkers?.length !== 0
    ) {
      // A subagent waiting for you brings its running parent back.
      return Math.max(returned, ...(thread.waitingWorkers ?? []).map((row) => row.latestTimestamp))
    }
    return Math.max(sent, thread.latestTimestamp, record?.reopenedAt ?? 0)
  }
}

export const threadDoneAt =
  (records: ThreadRecords): ThreadTime =>
  (thread) =>
    records.get(thread.paneKey)?.completionAt ?? thread.latestTimestamp

/** Latest first. */
export function sortThreads(
  threads: readonly SidebarThread[],
  timeOf: ThreadTime
): SidebarThread[] {
  return threads
    .map((thread) => ({ thread, time: timeOf(thread) }))
    .sort((a, b) => b.time - a.time || compareCodePoints(a.thread.paneKey, b.thread.paneKey))
    .map(({ thread }) => thread)
}

/** Only order and project membership live here. Row content is read by pane key. */
export function createThreadOrder() {
  let previous:
    | { sorted: SidebarThread[]; timeOf: ThreadTime; byPane: Map<string, SidebarThread> }
    | undefined
  return (threads: readonly SidebarThread[], timeOf: ThreadTime) => {
    const prior = previous
    if (
      prior &&
      prior.byPane.size === threads.length &&
      threads.every((thread) => {
        const old = prior.byPane.get(thread.paneKey)
        return old && old.worktree === thread.worktree && prior.timeOf(old) === timeOf(thread)
      })
    ) {
      return prior
    }
    previous = {
      sorted: sortThreads(threads, timeOf),
      timeOf,
      byPane: new Map(threads.map((thread) => [thread.paneKey, thread]))
    }
    return previous
  }
}
