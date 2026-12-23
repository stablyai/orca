import { runtimeEnvironmentConnectionPairingKey } from './runtime-environment-capability-evidence'
import { peekVerifiedSharedControlRuntime } from './runtime-environment-verified-runtime'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RemoteRuntimeRequestConnection } from '../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import type { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'

export type CachedRuntimeConnection = {
  pairingKey: string
  connection: RemoteRuntimeRequestConnection
}

export type CachedSharedControlConnection = {
  pairingKey: string
  connection: RemoteRuntimeSharedControlConnection
  answeredAt: () => number | null
}

/** Each server's cached request and shared-control sockets, keyed by its resolved id. */
export const requestConnections = new Map<string, CachedRuntimeConnection>()
export const sharedControlConnections = new Map<string, CachedSharedControlConnection>()

/** Replacing a socket alone does not prove it has reached the newly activated server. */
export function sharedControlReachedRuntime(
  environmentId: string,
  pairing: PairedRuntimeConnection,
  runtimeId: string
): boolean | undefined {
  const cached = sharedControlConnections.get(environmentId)
  if (!cached) {
    return
  }
  return (
    cached.pairingKey === runtimeEnvironmentConnectionPairingKey(pairing) &&
    peekVerifiedSharedControlRuntime(cached.connection)?.runtimeId === runtimeId
  )
}
