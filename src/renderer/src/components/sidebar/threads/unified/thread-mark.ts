import {
  AGENT_LIST_STATUS_RANK,
  type AgentListStatus
} from '#shared/agent-status/presentation/agent-list-status'
import { resolveProgramStatusPresentation } from '#shared/program-status/presentation'
import { userAttentionLine } from '#shared/program-status/user-attention'
import { activityThreadStatusId } from '../../../activity/threads/activity-thread-presentation'
import type { ThreadRecords } from './thread-sort'
import type { SidebarThread } from '../thread-record'

/** A state glyph, a failure that waits for usage to reset, the plain dot of a thread that is only unread, one
 *  back from a snooze, or one whose hook or script asked for the user. */
export type ThreadMark = AgentListStatus | 'limited' | 'unread' | 'woke' | 'asked'

export function threadStarted(thread: SidebarThread): boolean {
  return Boolean(thread.latestEvent || thread.currentAgentState || thread.paneEntry)
}

// Claude's CLI reports its limit only in the words of a rate-limit error.
const CLAUDE_LIMIT_LINE = /\bhit your (?:[\w-]+ )*limit\b|\busage limit\b/i

function hitUsageLimit(thread: SidebarThread): boolean {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const failure = entry?.mainAgent?.failure
  return (
    failure !== undefined &&
    (failure.usageLimit !== undefined ||
      failure.error === 'usage_limit_exceeded' ||
      (failure.error === 'rate_limit' && CLAUDE_LIMIT_LINE.test(failure.message ?? '')))
  )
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

/** What a hook or script asked the user for, in its own words. */
export function threadAsk(thread: SidebarThread): string | undefined {
  const entry = thread.currentAgentEntry ?? thread.paneEntry
  if (!entry?.userAttention || thread.saved) {
    return undefined
  }
  const { userAttention } = resolveProgramStatusPresentation(entry)
  return userAttention && userAttentionLine(userAttention)
}

/** What a thread says about itself; a read finish and a closed thread say nothing. */
export function threadMark(thread: SidebarThread): ThreadMark | undefined {
  const mark = agentMark(thread)
  return threadAsk(thread) && (!mark || rank(mark) > rank('asked')) ? 'asked' : mark
}

function agentMark(thread: SidebarThread): ThreadMark | undefined {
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

function rank(mark: ThreadMark): number {
  switch (mark) {
    case 'unread':
    case 'woke':
      return AGENT_LIST_STATUS_RANK.monitoring - 0.5
    case 'asked':
      return AGENT_LIST_STATUS_RANK.failed + 0.5
    case 'limited':
      return AGENT_LIST_STATUS_RANK.failed
    default:
      return AGENT_LIST_STATUS_RANK[mark]
  }
}

export function worstThreadMark(
  threads: readonly SidebarThread[],
  records: ThreadRecords | undefined
): ThreadMark | undefined {
  let worst: ThreadMark | undefined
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
