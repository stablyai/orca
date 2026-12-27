// Each catalogued paired server, whether it can be reached now and whether it serves a capability: what every
// host listing (bots, Activity's agent messages) is built from.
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
  /** Connected, or connected with its workspace window closed. */
  connected: boolean
  /** Whether its verified status lists the capability; null while no status is known (not connected, unverified). */
  serves: boolean | null
}

/** Every catalogued server in catalog order; test stores and early startup may have no catalog yet. */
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
