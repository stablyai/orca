import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'

export type CatalogServerCapability<E> = {
  environment: E
  hostId: ExecutionHostId
  connected: boolean
  serves: boolean | null
}

export function catalogServerCapabilities<E extends { id: string }>(
  environments: readonly E[] | null | undefined,
  statuses: RuntimeStatuses | null | undefined,
  capability: string
): CatalogServerCapability<E>[] {
  return (environments ?? []).map((environment) => {
    const entry = statuses?.get(environment.id)
    const connection = runtimeHostConnectionStateForEntry(entry)
    const connected = connection === 'connected' || connection === 'workspace-window-closed'
    const status = connected ? lastVerifiedRuntimeStatus(entry) : null
    return {
      environment,
      hostId: toRuntimeExecutionHostId(environment.id),
      connected,
      serves: status ? (status.capabilities?.includes(capability) ?? false) : null
    }
  })
}
