import type { HookListenerState } from '../../../listener-state'
import { mainAgentIdleSince } from '../../../main-agent-turn-state'
import { updateClaudeRunningNonAgentTask } from '../lifecycle/claude-roster-state'
import {
  forgetStoppedClaudeShellTask,
  oweClaudeShellTaskNotifications
} from './claude-owed-task-notifications'

/** Terminal status of each background task the lead transcript reported ended, by task id. */
export type ClaudeEndedTasks = Map<string, string>

const CLAUDE_ENDED_TASK_LIMIT = 256

export function recordClaudeEndedTask(
  ended: ClaudeEndedTasks,
  taskId: string,
  status: string
): void {
  ended.delete(taskId)
  ended.set(taskId, status)
  if (ended.size > CLAUDE_ENDED_TASK_LIMIT) {
    ended.delete(ended.keys().next().value!)
  }
}

/** An idle main agent's shells hold the pane, and no hook is certain to report their end. */
export function claudeIdlePaneAwaitsShellEnd(state: HookListenerState, paneKey: string): boolean {
  return (
    mainAgentIdleSince(state.claudeLeadStateByPaneKey.get(paneKey)) !== undefined &&
    state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)?.some(({ id }) => id) === true
  )
}

/** Retire only shells named by their own terminal notice; every other running task keeps its hold. */
export function retireEndedClaudeShells(
  state: HookListenerState,
  paneKey: string,
  ended: ClaudeEndedTasks
): boolean {
  if (!claudeIdlePaneAwaitsShellEnd(state, paneKey)) {
    return false
  }
  const running = state.claudeRunningNonAgentTasksByPaneKey.get(paneKey) ?? []
  const remaining = running.filter(({ id }) => id === undefined || !ended.has(id))
  if (remaining.length === running.length) {
    return false
  }
  updateClaudeRunningNonAgentTask(state, paneKey, remaining)
  const tasks = state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
  if (tasks) {
    for (const { id } of running) {
      // A user stop from /tasks never wakes the main agent, so nothing is owed.
      if (id !== undefined && ended.get(id) === 'killed') {
        forgetStoppedClaudeShellTask(tasks, id)
      }
    }
    oweClaudeShellTaskNotifications(
      tasks,
      new Set(remaining.flatMap(({ id }) => id ?? [])),
      Date.now()
    )
  }
  return true
}
