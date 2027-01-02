import { agentTurnHitUsageLimit } from '#shared/agent-status/lifecycle/agent-turn-usage-limit'
import {
  AGENT_LIST_STATUS_RANK,
  type AgentListStatus
} from '#shared/agent-status/presentation/agent-list-status'
import { activityThreadStatusId } from '../../../activity/threads/activity-thread-presentation'
import type { ThreadRecords } from './thread-sort'
import type { SidebarThread } from '../thread-record'

/** A state glyph, a failure that waits for usage to reset, the plain dot of a thread that is only unread, or one
 *  back from a snooze. */
export type ThreadMark = AgentListStatus | 'limited' | 'unread' | 'woke'

export function threadStarted(thread: SidebarThread): boolean {
  return Boolean(thread.latestEvent || thread.currentAgentState || thread.paneEntry)
}

function hitUsageLimit(thread: SidebarThread): boolean {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  return agentTurnHitUsageLimit(entry?.mainAgent?.failure)
}

export function threadAgentStatus(thread: SidebarThread): AgentListStatus | 'closed' | 'open' {
  if (thread.waitingWorkers) {
    return 'waiting'
  }
  if (thread.saved) {
    return 'closed'
  }
  return threadStarted(thread) ? activityThreadStatusId(thread) : 'open'
}

/** What a thread says about itself; a read finish and a closed thread say nothing. */
export function threadMark(thread: SidebarThread): ThreadMark | undefined {
  const state = threadAgentStatus(thread)
  if (state === 'closed' || state === 'open') {
    return thread.unread ? 'unread' : undefined
  }
  if (state === 'failed' && hitUsageLimit(thread)) {
    return 'limited'
  }
  return state === 'idle' || (state === 'done' && !thread.unread)
    ? thread.unread
      ? 'unread'
      : undefined
    : state
}

/** The one mark a row has room for: news comes before background tasks and the user's own Stop. */
export function threadCornerMark(
  thread: SidebarThread,
  mark = threadMark(thread)
): ThreadMark | undefined {
  return thread.unread &&
    (!mark || mark === 'done' || mark === 'monitoring' || mark === 'interrupted')
    ? 'unread'
    : mark
}

const rank = (mark: ThreadMark) =>
  mark === 'unread' || mark === 'woke'
    ? AGENT_LIST_STATUS_RANK.monitoring - 0.5
    : AGENT_LIST_STATUS_RANK[mark === 'limited' ? 'failed' : mark]

export function worstThreadMark(
  threads: readonly SidebarThread[],
  records: ThreadRecords | undefined,
  pending?: 'working' | 'failed'
): ThreadMark | undefined {
  let worst: ThreadMark | undefined = pending
  for (const thread of threads) {
    const mark =
      threadCornerMark(thread) ??
      (records?.get(thread.paneKey)?.wokeAt !== undefined ? 'woke' : undefined)
    if (mark && (!worst || rank(mark) < rank(worst))) {
      worst = mark
    }
  }
  return worst
}
