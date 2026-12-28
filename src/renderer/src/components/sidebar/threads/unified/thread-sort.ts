import { compareCodePoints } from '#shared/sidebar-list/sorting/text-order'
import type { SavedThread, SidebarThread } from '../thread-record'

export type ThreadRecords = Pick<ReadonlyMap<string, SavedThread>, 'get'>
type ThreadTime = (thread: SidebarThread) => number

/** Your last message, or the last turn's start where no one reports it, so finishing or asking keeps a thread's place. */
export const threadSentAt =
  (records: ThreadRecords): ThreadTime =>
  (thread) => {
    const record = records.get(thread.paneKey)
    return record?.sentAt || record?.turn || thread.latestTimestamp
  }

/** For a list without headings: a running thread keeps its place, and goes to the top when it stops or is restored. */
export function threadReturnedAt(records: ThreadRecords): ThreadTime {
  return (thread) => {
    const state = thread.currentAgentState
    const record = records.get(thread.paneKey)
    return state && state !== 'blocked' && state !== 'waiting'
      ? Math.max(record?.turn ?? 0, record?.sentAt ?? 0) || thread.latestTimestamp
      : Math.max(thread.latestTimestamp, record?.reopenedAt ?? 0)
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
