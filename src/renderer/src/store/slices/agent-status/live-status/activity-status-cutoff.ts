import { agentStatusAuthorityObservedAt } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { readWebChatMark } from '../structured-sessions/chat-read-mark-aliases'

export function activityStatusObservedAt(entry: AgentStatusEntry): number {
  // Migration notices stay fresh indefinitely. Their start time identifies the actual notice,
  // so clearing one must still let a restarted agent report on this pane.
  const observedAt = agentStatusAuthorityObservedAt(entry)
  return observedAt === Number.MAX_SAFE_INTEGER ? entry.stateStartedAt : observedAt
}

export function isActivityStatusCleared(entry: AgentStatusEntry, clearedAt: number): boolean {
  return (
    clearedAt > 0 &&
    entry.stateStartedAt <= clearedAt &&
    activityStatusObservedAt(entry) <= clearedAt
  )
}

/** The first newer report changes card and inbox visibility even when only the clocks moved.
 * Subsequent heartbeats must leave the aggregate epoch alone. */
export function crossedActivityClearCutoff(
  state: { activityClearedAtByPaneKey?: Record<string, number> },
  previous: AgentStatusEntry | undefined,
  current: AgentStatusEntry
): boolean {
  const cutoff = readWebChatMark(state, 'activityClearedAtByPaneKey', current.paneKey)
  return (
    !!cutoff &&
    !!previous &&
    isActivityStatusCleared(previous, cutoff) &&
    !isActivityStatusCleared(current, cutoff)
  )
}
