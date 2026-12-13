import type {
  RuntimeClientEvent,
  RuntimeClientEventStreamMessage
} from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { isNotificationAttentionAcknowledgement } from '../../../../../shared/notifications/notification-settings-types'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isRuntimeSubscriptionReplayResponse } from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
import { admitSshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-retained-payload-admission'
import { getRuntimeEnvironmentRevision } from '../environment-revisions/runtime-environment-revision'
import { subscribeRuntimeEnvironment } from '../environment-revisions/runtime-environment-pairing-refresh'
import { answerBrowserClientHostRequest } from '../../browser/client-hosting/browser-client-host-request-answer'
import {
  SECRETS_REQUEST_SETTLED_EVENT,
  SECRETS_REQUEST_UPDATED_EVENT,
  SECRETS_REQUESTED_EVENT
} from '../../../../../shared/secret-request-contract'
import {
  applySecretRequested,
  applySecretRequestSettled,
  applySecretRequestUpdated,
  pruneSecretRequestsOnReady
} from '@/lib/secret-requests/secret-request-store'
import {
  isSecretRequestedEvent,
  isSecretRequestSettledEvent,
  isSecretRequestUpdatedEvent
} from '@/lib/secret-requests/secret-request-event-guards'
import { readHostPRAutoRefreshCadence } from '@/store/github/refresh/remote-host-pr-auto-refresh-cadence-sync'
import { emitMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import { emitProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import { hostWindowEvent } from '@/lib/host-window-event'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const automaticAccountSwitchChanged = hostWindowEvent('orca:automatic-account-switch-changed')
export const onAutomaticAccountSwitchChanged = automaticAccountSwitchChanged.on
export type RuntimeClientEventSubscription = {
  unsubscribe: () => void
}

export async function subscribeRuntimeClientEvents(
  environmentId: string,
  onEvent: (event: RuntimeClientEvent) => void,
  onError: (error: unknown) => void = console.warn,
  // Control-outage events are lost, not queued. First replay-tagged response is the only signal to resync event-derived mirrors such as per-environment SSH state.
  onReplayedAfterReconnect?: () => void,
  // Managed SSH hosts reach this desktop's browser through the desktop browser bridge instead.
  // onReady: the host admitted the stream (its `ready`); a refusal arrives as ok:false instead.
  options: { hostsBrowserPages: boolean; onClose?: () => void; onReady?: () => void } = {
    hostsBrowserPages: false
  }
): Promise<RuntimeClientEventSubscription> {
  const handle = await subscribeRuntimeEnvironment(
    {
      selector: environmentId,
      method: 'runtime.clientEvents.subscribe',
      // Older servers ignore params; newer ones ask only sockets advertising host requests.
      ...(options.hostsBrowserPages ? { params: { browserHostRequests: true } } : {}),
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision: getRuntimeEnvironmentRevision(environmentId)
    },
    {
      onResponse: (response) => {
        handleRuntimeClientEventResponse(
          environmentId,
          response,
          onEvent,
          onError,
          onReplayedAfterReconnect,
          options.onReady
        )
      },
      onError,
      onClose: options.onClose
    }
  )
  return { unsubscribe: handle.unsubscribe }
}

function handleRuntimeClientEventResponse(
  environmentId: string,
  response: RuntimeRpcResponse<unknown>,
  onEvent: (event: RuntimeClientEvent) => void,
  onError: (error: unknown) => void,
  onReplayedAfterReconnect?: () => void,
  onReady?: () => void
): void {
  if (response.ok === false) {
    onError(response.error)
    return
  }
  if (isRuntimeSubscriptionReplayResponse(response)) {
    onReplayedAfterReconnect?.()
  }
  const message = response.result as RuntimeClientEventStreamMessage
  if (message.type === 'ready') {
    // orcad replays pending secret requests just before this; ones it didn't replay are gone.
    pruneSecretRequestsOnReady(environmentId)
    onReady?.()
    const hostId = toRuntimeExecutionHostId(environmentId)
    automaticAccountSwitchChanged.emit(hostId)
    emitMcpServersChangedWindowEvent(hostId)
    for (const sshState of message.snapshot?.sshStates ?? []) {
      const state = admitSshConnectionState(sshState.state, sshState.targetId)
      if (state) {
        onEvent({ type: 'sshStateChanged', targetId: sshState.targetId, state })
      } else {
        onError(new Error('Invalid retained SSH connection state'))
      }
    }
    return
  }
  if (message.type === 'end') {
    return
  }
  if (message.type === 'browserHostRequested') {
    void answerBrowserClientHostRequest(environmentId, message.requestId)
    return
  }
  // Agent secret requests go to their own store; the pane cards read it.
  if (message.type === SECRETS_REQUESTED_EVENT) {
    if (isSecretRequestedEvent(message)) {
      applySecretRequested(environmentId, message)
    }
    return
  }
  if (message.type === SECRETS_REQUEST_UPDATED_EVENT) {
    if (isSecretRequestUpdatedEvent(message)) {
      applySecretRequestUpdated(environmentId, message)
    }
    return
  }
  if (message.type === SECRETS_REQUEST_SETTLED_EVENT) {
    if (isSecretRequestSettledEvent(message)) {
      applySecretRequestSettled(environmentId, message)
    }
    return
  }
  // The host's own PR auto-refresh setting governs this client's timers for that host's workspaces.
  if (message.type === 'settingsChanged') {
    if (Array.isArray(message.keys) && message.keys.includes('prAutoRefresh')) {
      void readHostPRAutoRefreshCadence(environmentId)
    }
    if (
      Array.isArray(message.keys) &&
      (message.keys.includes('providerAccountOrder') ||
        message.keys.includes('experimentalAccountSwitching'))
    ) {
      emitProviderAccountOrderChanged(toRuntimeExecutionHostId(environmentId))
    }
    if (
      Array.isArray(message.keys) &&
      (message.keys.includes('automaticAccountSwitching') ||
        message.keys.includes('pausedAccounts'))
    ) {
      automaticAccountSwitchChanged.emit(toRuntimeExecutionHostId(environmentId))
    }
    return
  }
  if (message.type === 'sshStateChanged') {
    const state = admitSshConnectionState(message.state, message.targetId)
    if (state) {
      onEvent({ type: 'sshStateChanged', targetId: message.targetId, state })
    } else {
      onError(new Error('Invalid retained SSH connection state'))
    }
    return
  }
  if (isRuntimeClientEvent(message)) {
    onEvent(message)
  }
}

function isRuntimeClientEvent(
  message: RuntimeClientEventStreamMessage
): message is RuntimeClientEvent {
  return (
    (message.type === 'notificationAttentionAcknowledged' &&
      isNotificationAttentionAcknowledgement(message.acknowledgement)) ||
    message.type === 'reposChanged' ||
    message.type === 'worktreesChanged' ||
    message.type === 'workspaceMetadataSet' ||
    message.type === 'nativeChatLaunchDraftResolved' ||
    message.type === 'terminalSideEffects' ||
    message.type === 'sshStateChanged' ||
    message.type === 'automationsChanged' ||
    message.type === 'browserProfilesChanged' ||
    message.type === 'linearLinkedIssueUpdated' ||
    message.type === 'activateWorktree' ||
    message.type === 'worktreeTerminalSleepState' ||
    message.type === 'workspaceViewChanged' ||
    message.type === 'botsChanged' ||
    message.type === 'orchestrationSessionWorkersChanged' ||
    message.type === 'agentOrchestrationChanged' ||
    message.type === 'activityMarksChanged' ||
    message.type === 'peerMailReturned' ||
    message.type === 'mcpServersChanged' ||
    message.type === 'workspaceCleanupRunFinished' ||
    // A paired machine's relay host list changed: its WSL hosts are read again.
    message.type === 'relayHostsChanged' ||
    (message.type === 'agentCliUpdateFinished' && typeof message.agent === 'string')
  )
}
