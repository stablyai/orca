import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { toRuntimeExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import { tailscaleHostOfEndpoint } from '../../../../../../../shared/remote-runtime/remote-runtime-tailscale-hint'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { RemoteRuntimeRecoveryCause } from '../../remote-runtime/recovery/remote-runtime-recovery-copy'

// Only reconnecting proves transport loss. A failed probe can still have a live socket.
export function useRetryingServerOutage(environmentId: string | null): boolean {
  return useAppStoreKeyWhen(
    environmentId !== null,
    'runtimeStatusByEnvironmentId',
    (statuses) =>
      Boolean(
        environmentId &&
        runtimeHostConnectionStateForEntry(statuses.get(environmentId)) === 'reconnecting'
      ),
    false
  )
}

export function selectRemoteServerOutageCause(
  state: AppState,
  environmentId: string
): Extract<RemoteRuntimeRecoveryCause, 'connection-lost' | 'server-restarting'> {
  // Why only the updater: a server stop terminates sockets without a close code, so its own restart is the only evidence.
  return state.remoteServerUpdates.get(environmentId)?.phase === 'restarting'
    ? 'server-restarting'
    : 'connection-lost'
}

export function selectRuntimeServerName(state: AppState, environmentId: string): string {
  return selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId))
}

export function selectRuntimeServerTailscaleHost(
  state: AppState,
  environmentId: string
): string | null {
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  const endpoint =
    environment?.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment?.endpoints[0]
  return tailscaleHostOfEndpoint(endpoint?.endpoint)
}
