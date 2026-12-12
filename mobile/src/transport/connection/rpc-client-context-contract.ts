import type { HostClientAcquisition } from './host-client-acquisition-registry'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import type { MobileConnectionPath } from './stable-logical-rpc-client'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'

/** Re-dials one host. `null` where this document cannot dial: the page's shell owns the connection. */
export type ForceReconnect = ((hostId: string) => Promise<void>) | null

export type RefreshHostClientOptions = {
  keepActive?: boolean
  autoConnect?: boolean
}

export type RpcClientContextValue = {
  acquire: (
    hostId: string,
    acquisition: HostClientAcquisition,
    host?: HostProfile,
    /** A list or tab asking in passing: it never redials a disconnected or auto-connect-off computer. */
    passive?: boolean
  ) => RpcClient | null
  release: (hostId: string, acquisition: HostClientAcquisition) => void
  releaseAndCloseIfUnused: (hostId: string, acquisition: HostClientAcquisition) => void
  closeIfUnused: (hostId: string) => void
  forceReconnect: ForceReconnect
  refreshHostClient: (hostId: string, options?: RefreshHostClientOptions) => void
  forgetHostClient: (hostId: string) => void
  disconnectHostClient: (hostId: string) => void
  getState: (hostId: string) => ConnectionState
  getKnownState: (hostId: string) => ConnectionState | null
  getClientId: (hostId: string) => string | null
  getReconnectAttempt: (hostId: string) => number
  getLastConnectedAt: (hostId: string) => number | null
  getActivePath: (hostId: string) => MobileConnectionPath
  getPendingPath: (hostId: string) => MobileConnectionPath | null
  isPairingRejected: (hostId: string) => boolean
  getRelayHostReachability: (hostId: string) => RelayHostReachability
  subscribeHostState: (hostId: string, listener: (state: ConnectionState) => void) => () => void
  getAllClients: () => { hostId: string; client: RpcClient }[]
  subscribeAllHosts: (listener: () => void) => () => void
  primeHosts: (hosts: HostProfile[]) => void
}
