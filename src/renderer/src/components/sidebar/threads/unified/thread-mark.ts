import {
  AGENT_LIST_STATUS_RANK,
  type AgentListStatus
} from '../../../../../../shared/agent-status/presentation/agent-list-status'
import { activityThreadStatusId } from '../../../activity/threads/activity-thread-presentation'
import type { SidebarThread } from '../thread-record'

/** A state glyph, or the plain dot of a thread that is only unread. */
export type ThreadMark = AgentListStatus | 'unread'

export function threadStarted(thread: SidebarThread): boolean {
  return Boolean(thread.latestEvent || thread.currentAgentState || thread.paneEntry)
}

/** What a thread says about itself; a read finish and a closed thread say nothing. */
export function threadMark(thread: SidebarThread): ThreadMark | undefined {
  const state = threadStarted(thread) && !thread.saved ? activityThreadStatusId(thread) : 'idle'
  return state === 'idle' || (state === 'done' && !thread.unread)
    ? thread.unread
      ? 'unread'
      : undefined
    : state
}

const rank = (mark: ThreadMark) =>
  mark === 'unread' ? AGENT_LIST_STATUS_RANK.done : AGENT_LIST_STATUS_RANK[mark]

export function worstThreadMark(threads: readonly SidebarThread[]): ThreadMark | undefined {
  return threads
    .flatMap((thread) => threadMark(thread) ?? [])
    .toSorted((a, b) => rank(a) - rank(b))[0]
}
