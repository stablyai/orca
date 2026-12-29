import { announceHeldTerminal } from '@/lib/provider-accounts/restart-typing-hold'
import { hostAgentAvailabilityChanged } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import { emitAutomationsChangedWindowEvent } from '@/components/automations/events/automations-changed-window-event'
import { emitWorkspaceCleanupRunFinishedWindowEvent } from '@/runtime/workspace-cleanup/workspace-cleanup-run-finished-window-event'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { emitPeerMailReturnedWindowEvent } from '@/lib/peer-mail-returned-window-event'
import { emitCodexHistorySizeChangedWindowEvent } from '@/lib/codex-history-size-changed-window-event'
import { emitMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { noteRemoteAgentOrchestrationChanged } from '@/runtime/agent-orchestration/remote-agent-orchestration'
import { noteRemoteActivityMarksChanged } from '@/runtime/activity-marks/activity-mark-host-reads'
import { wakeSessionMirrorsForAgentAttention } from '@/runtime/web-session-tabs-sync/subscriptions/session-mirror-attention-wake'
import { directHostByRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-direct-hosts'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { relistOnRelayHostsChanged } from './relayed-wsl-host-client-events'

/** Routes a server's events that renderer pages and catalogs follow: window events, change notes,
 *  and a paired machine's relay-host-list re-read; true when handled. */
export function emitRuntimeClientWindowEvent(
  environmentId: string,
  event: RuntimeClientEvent,
  isStreamReady: (environmentId: string) => boolean
): boolean {
  if (event.type === 'settingsChanged') {
    if (event.keys.includes('disabledTuiAgents')) {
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
  if (event.type === 'terminalAgentAttention') {
    wakeSessionMirrorsForAgentAttention(environmentId)
    return true
  }
  if (event.type === 'agentHeldForUnsentText') {
    // A WSL host paired directly and through its Windows machine sends it on both routes.
    if (!directRouteDelivers(environmentId, isStreamReady)) {
      announceHeldTerminal(event, toRuntimeExecutionHostId(environmentId))
    }
    return true
  }
  if (event.type === 'workspaceCleanupRunFinished') {
    emitWorkspaceCleanupRunFinishedWindowEvent({ environmentId, run: event.run })
    return true
  }
  return relistOnRelayHostsChanged(environmentId, event)
}

/** Whether this is a relayed host whose direct pairing's stream is open; a link still opening delivers nothing yet. */
function directRouteDelivers(
  environmentId: string,
  isStreamReady: (environmentId: string) => boolean
): boolean {
  const direct = directHostByRelayedWslHost(useAppStore.getState(), readRuntimeStatuses()).get(
    toRuntimeExecutionHostId(environmentId)
  )
  const host = direct && parseExecutionHostId(direct)
  return host?.kind === 'runtime' && isStreamReady(host.environmentId)
}
