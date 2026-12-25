import type { AgentChildWorkInvocationFence } from '#shared/agent-status/child-work/agent-status-child-work'
import { agentChildWorkViewOffersStop } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import {
  isAgentChildWork,
  isLiveChildWork
} from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'

/** Only a complete list of addressable commands can be offered as one decision. */
export function queuedSwitchCommands(tasks: StructuredSessionBackgroundTasksView) {
  if (!tasks.isMonitoring || !tasks.supportsStop || tasks.incomplete || tasks.workerDock?.open) {
    return null
  }
  const commands: {
    childWorkId: string
    providerId: string
    label: string
    invocation: AgentChildWorkInvocationFence
  }[] = []
  const ids = new Set<string>()
  for (const child of tasks.children ?? []) {
    if (!isLiveChildWork(child)) {
      continue
    }
    const { providerId, invocation } = child
    const label = child.description?.trim() || child.name?.trim()
    if (
      child.kind !== 'command' ||
      isAgentChildWork(child) ||
      child.parentChildWorkId ||
      !agentChildWorkViewOffersStop(child) ||
      !providerId ||
      !label ||
      ids.has(providerId)
    ) {
      return null
    }
    ids.add(providerId)
    commands.push({ childWorkId: child.id, providerId, label, invocation })
  }
  return commands.length ? commands : null
}
