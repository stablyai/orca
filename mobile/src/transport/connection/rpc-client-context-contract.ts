import { createContext, useContext } from 'react'
import type { HostClientAcquisition } from './host-client-acquisition-registry'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import type { MobileConnectionPath } from './stable-logical-rpc-client'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'

/** Re-dials one host. A page asks its shell to dial at once. */
export type ForceReconnect = (hostId: string) => Promise<void>

export type RpcClientContextValue = {
  acquire: (
    hostId: string,
    acquisition: HostClientAcquisition,
    host?: HostProfile,
    /** A list or tab asking in passing: it never redials a computer the user disconnected. */
    passive?: boolean
  ) => RpcClient | null
  release: (hostId: string, acquisition: HostClientAcquisition) => void
  releaseAndCloseIfUnused: (hostId: string, acquisition: HostClientAcquisition) => void
  closeIfUnused: (hostId: string) => void
  forceReconnect: ForceReconnect
  /** False in a page: its app keeps a refused connection, which a nudge can't clear. */
  redialsRefused: boolean
  refreshHostClient: (hostId: string) => void
  forgetHostClient: (hostId: string) => void
  disconnectHostClient: (hostId: string) => void
  getState: (hostId: string) => ConnectionState
  hasPendingAcquisition: (hostId: string) => boolean
  getKnownState: (hostId: string) => ConnectionState | null
  /** The user's own Disconnect, which a plain 'disconnected' state does not prove. */
  isUserDisconnected: (hostId: string) => boolean
  /** Look up a client without acquiring it or starting a connection. */
  getExistingClient: (hostId: string) => RpcClient | null
  getClientId: (hostId: string) => string | null
  getReconnectAttempt: (hostId: string) => number
  getLastConnectedAt: (hostId: string) => number | null
  getActivePath: (hostId: string) => MobileConnectionPath
  getPendingPath: (hostId: string) => MobileConnectionPath | null
  isPairingRejected: (hostId: string) => boolean
  getRelayHostReachability: (hostId: string) => RelayHostReachability
  subscribeHostState: (hostId: string, listener: (state: ConnectionState) => void) => () => void
  getAllClients: () => { hostId: string; client: RpcClient; pairedPeerFingerprint?: string }[]
  subscribeAllHosts: (listener: () => void) => () => void
  primeHosts: (hosts: HostProfile[]) => void
}

export const RpcClientContext = createContext<RpcClientContextValue | null>(null)

export function useOptionalRpcClientContext(): RpcClientContextValue | null {
  return useContext(RpcClientContext)
}
