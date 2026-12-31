// An app page reaches every paired computer; each hook below asks for one by id, as the app's own provider does.
import { useEffect, useMemo, type ReactNode } from 'react'
import type { PageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import { BRIDGE_PAGE_CLIENT_ID } from '../../mobile-web-shell/bridge/client-state/bridge-page-client-identity'
import { followPageVisibility } from '../../mobile-web-shell/bridge/page-lifecycle/page-foreground-clock'
import type { ConnectionState } from './connection-state'
import type { HostClientAcquisition } from './host-client-acquisition-registry'
import { PageClientContext } from './page-client-context.web'
import { RpcClientContext, type RpcClientContextValue } from './rpc-client-context-contract'

function createAppPageConnections(computers: PageComputers): RpcClientContextValue {
  const holders = new Map<string, Set<HostClientAcquisition>>()
  const { clientOf } = computers
  // A bridge kept open between two screens is taken up again without a word from it.
  const holdListeners = new Set<(hostId: string) => void>()
  const holdsMoved = (hostId: string): void => holdListeners.forEach((listener) => listener(hostId))
  const disconnected = (hostId: string): boolean => computers.facts().disconnected.includes(hostId)
  const knownState = (hostId: string): ConnectionState | null =>
    disconnected(hostId) ? 'disconnected' : (clientOf(hostId)?.getState() ?? null)

  // A computer's client can come after its first reader, so follow the client and its state together.
  function subscribeHostState(
    hostId: string,
    listener: (state: ConnectionState) => void
  ): () => void {
    let bound: BridgeRpcClient | null = null
    let unbind = (): void => {}
    const tell = (): void => listener(knownState(hostId) ?? 'connecting')
    const bind = (): boolean => {
      const next = clientOf(hostId)
      if (next === bound) {
        return false
      }
      unbind()
      bound = next
      const stops = next ? [next.onStateChange(tell), next.onConnectionPathChange(tell)] : []
      unbind = () => stops.forEach((stop) => stop())
      return true
    }
    bind()
    const stopClients = computers.onClients((moved) => {
      if (moved === hostId && bind()) {
        tell()
      }
    })
    const onHolds = (moved: string): void => {
      if (moved === hostId) {
        tell()
      }
    }
    holdListeners.add(onHolds)
    let wasDisconnected = disconnected(hostId)
    const stopFacts = computers.onFacts(() => {
      if (disconnected(hostId) !== wasDisconnected) {
        wasDisconnected = !wasDisconnected
        tell()
      }
    })
    return () => {
      stopClients()
      stopFacts()
      holdListeners.delete(onHolds)
      unbind()
    }
  }

  const act = (action: Parameters<PageComputers['act']>[0]): void => {
    void computers.act(action).catch((error: unknown) => {
      console.warn('[app-page] the app did not take an action', { action: action.action, error })
    })
  }
  const release = (hostId: string, acquisition: HostClientAcquisition): void => {
    const held = holders.get(hostId)
    if (held?.delete(acquisition)) {
      computers.release(hostId)
      if (held.size === 0) {
        holdsMoved(hostId)
      }
    }
  }
  const heldIds = (): string[] =>
    [...holders].flatMap(([hostId, held]) => (held.size > 0 ? [hostId] : []))

  return {
    acquire: (hostId, acquisition) => {
      const held = holders.get(hostId) ?? new Set()
      holders.set(hostId, held)
      if (!held.has(acquisition)) {
        held.add(acquisition)
        computers.hold(hostId)
        if (held.size === 1 && clientOf(hostId) !== null) {
          holdsMoved(hostId)
        }
      }
      return clientOf(hostId)
    },
    release,
    releaseAndCloseIfUnused: release,
    // The app closes a connection once nothing on the phone holds it.
    closeIfUnused: () => {},
    // Its bridge has not answered yet, which is not the same as unreachable.
    hasPendingAcquisition: (hostId) =>
      (holders.get(hostId)?.size ?? 0) > 0 && clientOf(hostId) === null,
    forceReconnect: async (hostId) => {
      await computers.act({ action: 'reconnect', hostId })
    },
    redialsRefused: true,
    refreshHostClient: () => {},
    forgetHostClient: () => {},
    disconnectHostClient: (hostId) => act({ action: 'disconnect', hostId }),
    getState: (hostId) => knownState(hostId) ?? 'connecting',
    getKnownState: knownState,
    isUserDisconnected: disconnected,
    getExistingClient: clientOf,
    getClientId: () => BRIDGE_PAGE_CLIENT_ID,
    getReconnectAttempt: (hostId) => clientOf(hostId)?.getReconnectAttempt() ?? 0,
    getLastConnectedAt: (hostId) => clientOf(hostId)?.getLastConnectedAt() ?? null,
    getActivePath: (hostId) => clientOf(hostId)?.getActivePath() ?? 'lan',
    getPendingPath: (hostId) => clientOf(hostId)?.getPendingPath() ?? null,
    isPairingRejected: (hostId) => clientOf(hostId)?.getState() === 'auth-failed',
    getRelayHostReachability: (hostId) =>
      clientOf(hostId)?.getRelayHostReachability() ?? 'connecting',
    subscribeHostState,
    getAllClients: () =>
      heldIds().flatMap((hostId) => {
        const client = clientOf(hostId)
        const pairedPeerFingerprint = computers
          .facts()
          .computers?.find(({ id }) => id === hostId)?.pairedPeerFingerprint
        return client
          ? [{ hostId, client, ...(pairedPeerFingerprint && { pairedPeerFingerprint }) }]
          : []
      }),
    subscribeAllHosts: (listener) => {
      const stops = new Map<string, () => void>()
      const follow = (hostId: string): void => {
        if (!stops.has(hostId)) {
          stops.set(
            hostId,
            subscribeHostState(hostId, () => listener())
          )
        }
      }
      heldIds().forEach(follow)
      const stopClients = computers.onClients((hostId) => {
        follow(hostId)
        listener()
      })
      const onHolds = (hostId: string): void => {
        follow(hostId)
        listener()
      }
      holdListeners.add(onHolds)
      return () => {
        stopClients()
        holdListeners.delete(onHolds)
        stops.forEach((stop) => stop())
      }
    },
    primeHosts: () => {}
  }
}

export function AppPageRpcClientProvider({
  client,
  computers,
  children
}: {
  client: BridgeRpcClient
  computers: PageComputers
  children: ReactNode
}) {
  const value = useMemo(() => createAppPageConnections(computers), [computers])
  useEffect(() => followPageVisibility(document), [])
  return (
    <PageClientContext.Provider value={client}>
      <RpcClientContext.Provider value={value}>{children}</RpcClientContext.Provider>
    </PageClientContext.Provider>
  )
}
