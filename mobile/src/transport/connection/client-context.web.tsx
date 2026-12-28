// The shell owns pairing and transport; carry its existing client through the page bridge.
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import { followPageVisibility } from '../../mobile-web-shell/bridge/page-lifecycle/page-foreground-clock'
import { BRIDGE_PAGE_CLIENT_ID } from '../../mobile-web-shell/bridge/client-state/bridge-page-client-identity'
import type {
  PageBackConsumer,
  PageBackHold
} from '../../mobile-web-shell/bridge/page-lifecycle/page-back-consumers'
import {
  BackClaimScopeContext,
  RouteBackActiveContext,
  RouteShownContext
} from '../../navigation/route-shown'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  RpcClientContext,
  useOptionalRpcClientContext,
  type RpcClientContextValue
} from './rpc-client-context-contract'

// Keep page session routing separate from the shared screen client contract.
const PageClientCtx = createContext<BridgeRpcClient | null>(null)

// Inject the entry’s initialized client; building another would compete for the channel’s one onmessage slot.
export function RpcClientProvider({
  client,
  children
}: {
  client: BridgeRpcClient
  children: ReactNode
}) {
  useEffect(() => followPageVisibility(document), [])
  const acquiredRef = useRef<Set<string>>(new Set())

  const value = useMemo<RpcClientContextValue>(() => {
    // Like native host state, path changes re-notify with the current state so labels re-read.
    const subscribeHostState = (listener: (next: ConnectionState) => void) => {
      const unsubscribeState = client.onStateChange(listener)
      const unsubscribePath = client.onConnectionPathChange(() => listener(client.getState()))
      return () => {
        unsubscribeState()
        unsubscribePath()
      }
    }
    return {
      // Every route in this document reaches the one host the shell opened.
      acquire: (hostId: string) => {
        acquiredRef.current.add(hostId)
        return client
      },
      // The shell owns connection lifecycle; the page cannot reopen a client after goodbye.
      release: () => {},
      releaseAndCloseIfUnused: () => {},
      closeIfUnused: () => {},
      // Null hides reconnect controls the page cannot fulfill; wait for shell recovery.
      forceReconnect: null,
      refreshHostClient: () => {},
      forgetHostClient: () => {},
      disconnectHostClient: () => {},
      getState: () => client.getState(),
      hasPendingAcquisition: () => false,
      // Nothing mounts before `init`, so the page's state is never the unknown this answers null for.
      getKnownState: () => client.getState(),
      getExistingClient: (hostId) => (acquiredRef.current.has(hostId) ? client : null),
      /** A placeholder the shell swaps for this device's real identity, never the credential. */
      getClientId: () => BRIDGE_PAGE_CLIENT_ID,
      getReconnectAttempt: () => client.getReconnectAttempt(),
      getLastConnectedAt: () => client.getLastConnectedAt(),
      // The shell's snapshots carry its paths; the page has no independent transport.
      getActivePath: () => client.getActivePath(),
      getPendingPath: () => client.getPendingPath(),
      // A pairing verdict, and pairing happened natively before this document existed.
      isPairingRejected: () => false,
      getRelayHostReachability: () => client.getRelayHostReachability(),
      subscribeHostState: (_hostId: string, listener: (next: ConnectionState) => void) =>
        subscribeHostState(listener),
      getAllClients: () =>
        [...acquiredRef.current].map((hostId) => ({
          hostId,
          client,
          pairedPeerFingerprint:
            hostId === client.getShellSession()?.host?.id
              ? client.getShellSession()?.host?.pairedPeerFingerprint
              : undefined
        })),
      subscribeAllHosts: (listener: () => void) => subscribeHostState(() => listener()),
      primeHosts: (_hosts: HostProfile[]) => {}
    }
  }, [client])

  return (
    <PageClientCtx.Provider value={client}>
      <RpcClientContext.Provider value={value}>{children}</RpcClientContext.Provider>
    </PageClientCtx.Provider>
  )
}

// Shared/native mounts may have no page provider; return null so optional seams degrade without crashing.
export function usePageBridgeClientIfPresent(): BridgeRpcClient | null {
  return useContext(PageClientCtx) ?? null
}

/** Claims shell Back for the current HostStack screen; hidden screens decline without losing stack order. */
export function usePageBackClaim(
  claim: PageBackConsumer | null,
  placement: PageBackHold['placement'] = 'top'
): void {
  const scope = useContext(BackClaimScopeContext)
  const active = useContext(RouteBackActiveContext)
  const shown = useContext(RouteShownContext) && active
  const client = useContext(PageClientCtx) ?? null
  const latest = useRef({ claim, client, shown })
  // Refresh refs after commit before registration so discarded renders cannot change active behavior.
  useEffect(() => {
    latest.current = { claim, client, shown }
  })
  const claimed = claim !== null && client !== null

  useEffect(() => {
    if (!claimed) {
      return
    }
    return latest.current.client?.claimBack(
      () => (latest.current.shown ? (latest.current.claim?.() ?? false) : false),
      { scope, placement }
    )
  }, [claimed, scope, placement])
}

/** For the page-only seams that need the bridge itself rather than the client contract over it. */
export function usePageBridgeClient(): BridgeRpcClient {
  const client = useContext(PageClientCtx)
  if (!client) {
    throw new Error('usePageBridgeClient must be used within RpcClientProvider')
  }
  return client
}

export { useOptionalRpcClientContext }

export function useRpcClientContext(): RpcClientContextValue {
  const value = useContext(RpcClientContext)
  if (!value) {
    throw new Error('useRpcClientContext must be used within RpcClientProvider')
  }
  return value
}
