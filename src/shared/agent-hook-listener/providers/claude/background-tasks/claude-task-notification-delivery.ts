import type { readClaudeBackgroundAgentTasks } from './claude-background-task-inventory'
import {
  forgetStoppedClaudeShellTask,
  oweClaudeShellTaskNotifications,
  readClaudeBackgroundTaskLaunch,
  recordClaudeBackgroundTaskLaunch,
  recordClaudeUnconfirmedAgentNotification,
  settleClaudeTaskNotification
} from './claude-owed-task-notifications'
import { readClaudeTaskNotification } from './claude-task-notification-text'
import type { HookListenerState } from '../../../listener-state'
import { readString } from '../../../tool-input-preview'

/** Records the background task a main-agent tool result launched or stopped; false when it names neither. */
export function recordClaudeTaskToolResult(
  state: HookListenerState,
  paneKey: string,
  hookPayload: Record<string, unknown>
): boolean {
  const tasks = state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
  const toolName = readString(hookPayload, 'tool_name')
  const response = hookPayload['tool_response']
  const launch = readClaudeBackgroundTaskLaunch(toolName, response, hookPayload['tool_input'])
  if (launch) {
    const launched = tasks ?? new Map()
    state.claudeLaunchedBackgroundTasksByPaneKey.set(paneKey, launched)
    recordClaudeBackgroundTaskLaunch(launched, launch)
    return true
  }
  if (!tasks || toolName !== 'TaskStop' || typeof response !== 'object' || !response) {
    return false
  }
  const stoppedId = readString({ ...response }, 'task_id')
  return stoppedId !== undefined && forgetStoppedClaudeShellTask(tasks, stoppedId)
}

/** Track main-agent launches only: child-launched task notifications wake that child, not this pane. */
export function trackClaudeTaskNotificationDelivery(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  inventory: ReturnType<typeof readClaudeBackgroundAgentTasks>
): boolean {
  let tasks = state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
  if (eventName === 'PostToolUse') {
    recordClaudeTaskToolResult(state, paneKey, hookPayload)
    return false
  }
  if (eventName === 'UserPromptSubmit') {
    const notification = readClaudeTaskNotification(readString(hookPayload, 'prompt') ?? '')
    const child = notification
      ? state.claudeSubagentRosterByPaneKey.get(paneKey)?.get(notification.taskId)
      : undefined
    if (notification && child?.state === 'working' && child.restoredFromSnapshot !== true) {
      tasks ??= new Map()
      recordClaudeUnconfirmedAgentNotification(tasks, notification.taskId)
      state.claudeLaunchedBackgroundTasksByPaneKey.set(paneKey, tasks)
    }
    const task = notification ? tasks?.get(notification.taskId) : undefined
    const knownTask = task !== undefined && task.notificationDelivered !== true
    const lead = state.claudeLeadStateByPaneKey.get(paneKey)
    const own = lead?.waitingAgentId !== undefined ? lead.stateBeforeWait : lead
    // Why: a repeated notification cannot end its still-unfinished foreground cycle.
    const continuesWakeupTurn =
      notification !== null && own?.state !== 'done' && own?.taskWakeupTurn === true
    if (tasks && notification?.status) {
      settleClaudeTaskNotification(tasks, notification.taskId)
    }
    return knownTask || continuesWakeupTurn
  } else if ((eventName === 'Stop' || eventName === 'StopFailure') && inventory.present) {
    if (inventory.runningAgentWaitIds.length > 0) {
      tasks ??= new Map()
      state.claudeLaunchedBackgroundTasksByPaneKey.set(paneKey, tasks)
      for (const id of inventory.runningAgentWaitIds) {
        recordClaudeBackgroundTaskLaunch(tasks, {
          id,
          kind: 'shell',
          awaitsAgents: true,
          listedOnly: true
        })
      }
    }
    if (tasks) {
      oweClaudeShellTaskNotifications(tasks, new Set(inventory.runningNonAgentTaskIds), Date.now())
    }
  }
  return false
}
