import { switchCommandRoster } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'

export function queuedSwitchCommands(tasks: StructuredSessionBackgroundTasksView) {
  if (!tasks.isMonitoring || !tasks.supportsStop || tasks.incomplete || tasks.workerDock?.open) {
    return null
  }
  return switchCommandRoster(tasks.children)
}
