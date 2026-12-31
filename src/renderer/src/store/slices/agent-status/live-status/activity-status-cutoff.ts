import { agentStatusAuthorityObservedAt } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { readWebChatMark } from '../structured-sessions/chat-read-mark-aliases'

export function isActivityStatusCleared(entry: AgentStatusEntry, clearedAt: number): boolean {
  return (
    clearedAt > 0 &&
    entry.stateStartedAt <= clearedAt &&
    agentStatusAuthorityObservedAt(entry) <= clearedAt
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
