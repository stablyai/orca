import { agentListStatusNeedsYou } from '#shared/agent-status/presentation/agent-list-status'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { compareCodePoints } from '#shared/sidebar-list/sorting/text-order'
import { activityThreadStatusId } from '../../../activity/threads/activity-thread-presentation'
import type { SavedThread, SidebarThread } from '../thread-record'

export type ThreadRecords = ReadonlyMap<string, SavedThread>
type ThreadTime = (thread: SidebarThread) => number

/** When the last turn began, so a thread that finishes or asks something keeps its place. */
export const threadSentAt =
  (records: ThreadRecords): ThreadTime =>
  (thread) =>
    records.get(thread.paneKey)?.turn || thread.latestTimestamp

/** For a list without headings: a running thread keeps its place, and goes to the top when it stops or is restored. */
export function threadReturnedAt(records: ThreadRecords): ThreadTime {
  const sentAt = threadSentAt(records)
  return (thread) => {
    const state = thread.currentAgentState
    return state && state !== 'blocked' && state !== 'waiting'
      ? sentAt(thread)
      : Math.max(thread.latestTimestamp, records.get(thread.paneKey)?.reopenedAt ?? 0)
  }
}

export const threadDoneAt =
  (records: ThreadRecords): ThreadTime =>
  (thread) =>
    records.get(thread.paneKey)?.completionAt ?? thread.latestTimestamp

export function sortThreads(
  threads: readonly SidebarThread[],
  sortBy: UnifiedSidebarView['threadSortBy'],
  timeOf: ThreadTime
): SidebarThread[] {
  return threads
    .map((thread) => ({
      thread,
      time: timeOf(thread),
      needsYou: sortBy === 'smart' && agentListStatusNeedsYou(activityThreadStatusId(thread))
    }))
    .sort(
      (a, b) =>
        (sortBy === 'name' ? a.thread.paneTitle.localeCompare(b.thread.paneTitle) : 0) ||
        Number(b.needsYou) - Number(a.needsYou) ||
        b.time - a.time ||
        compareCodePoints(a.thread.paneKey, b.thread.paneKey)
    )
    .map(({ thread }) => thread)
}
