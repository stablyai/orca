import type { AgentPaneThread } from './activity-thread-types'
import { activityThreadStatusId } from './activity-thread-presentation'

/** What the thread's state dot shows: its verdict, an unread completion, and an approval wait. */
export function activityThreadStateDotProps(thread: AgentPaneThread): {
  state: ReturnType<typeof activityThreadStatusId>
  unread: boolean
  approval: boolean
} {
  return {
    state: activityThreadStatusId(thread),
    unread: thread.unread,
    approval: thread.currentAgentEntry?.waitKind === 'approval'
  }
}
