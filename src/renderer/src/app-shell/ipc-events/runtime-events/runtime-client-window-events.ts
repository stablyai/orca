import { announceHeldTerminal } from '@/lib/provider-accounts/restart-typing-hold'
import { hostAgentAvailabilityChanged } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import { emitAutomationsChangedWindowEvent } from '@/components/automations/events/automations-changed-window-event'
import { refreshPairedHostGitStatus } from '@/components/right-sidebar/source-control/sync/git-status-push-signal-refresh'
import { emitWorkspaceCleanupRunFinishedWindowEvent } from '@/runtime/workspace-cleanup/workspace-cleanup-run-finished-window-event'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { emitPeerMailReturnedWindowEvent } from '@/lib/peer-mail-returned-window-event'
import { emitCodexHistorySizeChangedWindowEvent } from '@/lib/codex-history-size-changed-window-event'
import { emitMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import { emitThreadsChangedWindowEvent } from '@/lib/threads-changed-window-event'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { noteRemoteAgentOrchestrationChanged } from '@/runtime/agent-orchestration/remote-agent-orchestration'
import { noteRemoteActivityMarksChanged } from '@/runtime/activity-marks/activity-mark-host-reads'
import { wakeSessionMirrorsForAgentAttention } from '@/runtime/web-session-tabs-sync/subscriptions/session-mirror-attention-wake'
import { relistOnRelayHostsChanged } from './relayed-wsl-host-client-events'

const AGENT_LAUNCH_PREFERENCES_KEYS = new Set([
  'defaultTuiAgent',
  'disabledTuiAgents',
  'agentCmdOverrides',
  'agentDefaultArgs',
  'agentLaunchChoices',
  'customCliAgents',
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'nativeChatDefaults',
  'agentDefaultSurface',
  'agentDefaultSurfaceChosen',
  'nativeChatProviders'
])

/** Routes a server's events that renderer pages and catalogs follow: window events, change notes,
 *  and a paired machine's relay-host-list re-read; true when handled. */
export function emitRuntimeClientWindowEvent(
  environmentId: string,
  event: RuntimeClientEvent
): boolean {
  if (event.type === 'settingsChanged') {
    if (event.keys.some((key) => AGENT_LAUNCH_PREFERENCES_KEYS.has(key))) {
      hostAgentAvailabilityChanged(environmentId)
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
  if (event.type === 'threadsChanged') {
    emitThreadsChangedWindowEvent(toRuntimeExecutionHostId(environmentId))
    return true
  }
  if (event.type === 'codexHistorySizeChanged') {
    emitCodexHistorySizeChangedWindowEvent(toRuntimeExecutionHostId(environmentId))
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
  if (event.type === 'gitStatusChanged') {
    refreshPairedHostGitStatus(toRuntimeExecutionHostId(environmentId), event)
    return true
  }
  if (event.type === 'terminalAgentAttention') {
    wakeSessionMirrorsForAgentAttention(environmentId)
    return true
  }
  if (event.type === 'agentHeldForUnsentText') {
    announceHeldTerminal(event, {
      hostId: toRuntimeExecutionHostId(environmentId),
      noticeId: event.noticeId
    })
    return true
  }
  if (event.type === 'workspaceCleanupRunFinished') {
    emitWorkspaceCleanupRunFinishedWindowEvent({ environmentId, run: event.run })
    return true
  }
  return relistOnRelayHostsChanged(environmentId, event)
}
