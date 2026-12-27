import { useCallback, useSyncExternalStore } from 'react'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isRemovedRelayedWslHost,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from './runtime-host-connection-state'

/** Its status goes with it, which alone reads as a host still being checked. */
export function useRemovedRelayedWslHost(environmentId: string | null): boolean {
  const read = useCallback(() => isRemovedRelayedWslHost(environmentId), [environmentId])
  return useSyncExternalStore(subscribeRelayedWslHosts, read, read)
}

/** The host's name while it is offline or removed; null while it answers or may still come back. */
export function useOfflineRuntimeHostLabel(environmentId: string | null): string | null {
  const removed = useRemovedRelayedWslHost(environmentId)
  const disconnected = useRuntimeHostStatusSelector(
    environmentId,
    (entry) =>
      environmentId !== null &&
      isDisconnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))
  )
  return useAppStoreFieldsWhen(
    removed || disconnected,
    EXECUTION_HOST_LABEL_FIELDS,
    (state) =>
      environmentId === null
        ? null
        : selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId)),
    null
  )
}
