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
