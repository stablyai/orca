import { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../../shared/execution-host/execution-host'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '../../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { tailscaleHostOfEndpoint } from '../../../../../../../shared/remote-runtime/remote-runtime-tailscale-hint'
import {
  fallbackRemoteServerName,
  type RemoteRuntimeRecoveryCause
} from '../../remote-runtime/recovery/remote-runtime-recovery-copy'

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
  updates: AppState['remoteServerUpdates'],
  environmentId: string
): Extract<RemoteRuntimeRecoveryCause, 'connection-lost' | 'server-restarting'> {
  // Only the updater can confirm that a dropped connection was a restart.
  return updates.get(environmentId)?.phase === 'restarting'
    ? 'server-restarting'
    : 'connection-lost'
}

export function useRecoveryServerDetails(environmentId: string | null) {
  const t = useTranslate()
  const hostId = environmentId ? toRuntimeExecutionHostId(environmentId) : LOCAL_EXECUTION_HOST_ID
  const sharedHost = useSharedBotHostOf(hostId)
  const relayed = useSyncExternalStore(subscribeRelayedWslHosts, () => relayedWslHostOf(hostId))
  const machineName = useRuntimeHostStatusSelector(
    environmentId,
    (entry) => entry?.status?.machineName
  )
  const serverName = useAppStoreFieldsWhen(
    Boolean(environmentId),
    EXECUTION_HOST_LABEL_FIELDS,
    (state) =>
      recomputeOn([relayed, machineName], () =>
        selectExecutionHostDisplayLabel(state, hostId, { t, sharedHost })
      ),
    null
  )
  const tailscaleHost = useAppStoreKeyWhen(
    Boolean(environmentId),
    'runtimeEnvironments',
    (environments) => (environmentId ? selectTailscaleHost(environments, environmentId) : null),
    null
  )
  return { serverName: serverName ?? recomputeOn([t], fallbackRemoteServerName), tailscaleHost }
}

function selectTailscaleHost(
  environments: AppState['runtimeEnvironments'],
  environmentId: string
): string | null {
  const environment = runtimeEnvironmentById(environments, environmentId)
  const endpoint =
    environment?.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment?.endpoints[0]
  return tailscaleHostOfEndpoint(endpoint?.endpoint)
}
