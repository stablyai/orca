import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { claudePermissionStillAsks } from '#shared/agent-status/lifecycle/agent-transitions'
import type { AgentCompletionStatusSnapshot } from './agent-completion-coordinator-types'

export function isSupersededAgentCompletionSnapshot(
  storedAgentStatus:
    | Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'turnEndedAt' | 'permissionSettled'>
    | undefined,
  snapshot: AgentCompletionStatusSnapshot | undefined
): boolean {
  if (!storedAgentStatus || !snapshot || snapshot.switchFailure) {
    return false
  }
  if (
    storedAgentStatus.state === 'working' &&
    claudePermissionStillAsks(snapshot, storedAgentStatus)
  ) {
    return false
  }
  const comparableStateStartedAt = snapshot.localStateStartedAt ?? snapshot.stateStartedAt
  if (typeof comparableStateStartedAt !== 'number') {
    return storedAgentStatus.state !== snapshot.state
  }
  // Quiet-window delays can outlive the observed turn; reject snapshots after newer pane activity.
  if (storedAgentStatus.stateStartedAt > comparableStateStartedAt) {
    return true
  }
  const hasStampedTurn =
    typeof snapshot.turnCompletedAt === 'number' && Number.isFinite(snapshot.turnCompletedAt)
  if (storedAgentStatus.stateStartedAt !== comparableStateStartedAt) {
    return false
  }
  // Why: within one done segment, a later host turn end supersedes the delayed earlier one.
  return storedAgentStatus.state !== snapshot.state
    ? !hasStampedTurn
    : snapshot.turnEndedAt !== undefined &&
        (storedAgentStatus.turnEndedAt ?? 0) > snapshot.turnEndedAt
}
