import { emitAutomationsChangedWindowEvent } from '@/components/automations/events/automations-changed-window-event'
import { emitWorkspaceCleanupRunFinishedWindowEvent } from '@/components/workspace-cleanup/events/workspace-cleanup-run-finished-window-event'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { emitPeerMailReturnedWindowEvent } from '@/lib/peer-mail-returned-window-event'
import { emitMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { noteRemoteAgentOrchestrationChanged } from '@/runtime/agent-orchestration/remote-agent-orchestration'
import { noteRemoteActivityMarksChanged } from '@/runtime/activity-marks/activity-mark-host-reads'
import { showRemoteAgentHookInstallToast } from '@/components/agent-hook-consent/remote-agent-hook-install-toast'
import { useAppStore } from '@/store/index'

/** Delivers scoped host events to the window's consumers. */
export function handleRuntimeClientWindowEvent(
  environmentId: string,
  event: RuntimeClientEvent
): boolean {
  if (event.type === 'remoteAgentHooksAdded') {
    const host = useAppStore.getState().runtimeEnvironments.find(({ id }) => id === environmentId)
    if (host) {
      showRemoteAgentHookInstallToast(host, event)
    }
    return true
  }
  if (event.type === 'automationsChanged') {
    // Why: without the environment the subscriber cannot attribute the changed authority.
    emitAutomationsChangedWindowEvent({
      environmentId,
      ...(event.selector ? { selector: event.selector } : {}),
      ...(event.reason ? { reason: event.reason } : {})
    })
    return true
  }
  if (event.type === 'peerMailReturned') {
    emitPeerMailReturnedWindowEvent(toRuntimeExecutionHostId(environmentId))
    return true
  }
  if (event.type === 'mcpServersChanged') {
    emitMcpServersChangedWindowEvent(toRuntimeExecutionHostId(environmentId))
    return true
  }
  if (event.type === 'agentOrchestrationChanged') {
    noteRemoteAgentOrchestrationChanged(environmentId)
    return true
  }
  if (event.type === 'activityMarksChanged') {
    noteRemoteActivityMarksChanged(environmentId)
    return true
  }
  if (event.type === 'workspaceCleanupRunFinished') {
    emitWorkspaceCleanupRunFinishedWindowEvent({ environmentId, run: event.run })
    return true
  }
  return false
}
