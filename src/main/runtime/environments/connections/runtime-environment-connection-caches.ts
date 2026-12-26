import type { RemoteRuntimeRequestConnection } from '../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import type { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'

export type CachedRuntimeConnection = {
  pairingKey: string
  capabilitiesKey: string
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
