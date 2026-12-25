import {
  agentSessionBackgroundTasksEqual,
  type AgentSessionBackgroundTaskState
} from './agent-session-background-task-wire'
import { agentChildWorkViewsEqual } from '../../agent-status/child-work/agent-status-child-work-view-wire'

/** Structural equality so a republished roster never churns transcript identity. */
export function backgroundTaskStatesEqual(
  left: AgentSessionBackgroundTaskState | null | undefined,
  right: AgentSessionBackgroundTaskState | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (
    !left ||
    !right ||
    left.state !== right.state ||
    left.supportsTaskStop !== right.supportsTaskStop ||
    left.hasLiveSchedule !== right.hasLiveSchedule ||
    left.switchGeneration !== right.switchGeneration ||
    left.supportsStopAll !== right.supportsStopAll ||
    left.incomplete !== right.incomplete ||
    left.lastSendAt !== right.lastSendAt ||
    left.workerDock?.revision !== right.workerDock?.revision ||
    left.workerDock?.open !== right.workerDock?.open
  ) {
    return false
  }
  return (
    agentSessionBackgroundTasksEqual(left.tasks, right.tasks) &&
    agentSessionBackgroundTasksEqual(left.settledTasks, right.settledTasks) &&
    agentChildWorkViewsEqual(left.children, right.children) &&
    agentChildWorkViewsEqual(left.finishedRuns, right.finishedRuns)
  )
}
