import { useMemo } from 'react'
import { useWorkspacePeerRouteSupport } from '../../navigation/use-workspace-peer-route-support'
import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { peerBoundRpcClient } from './peer-bound-rpc-client'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { relayHostsFeed, useRelayHosts } from './relay-hosts-feed'
import { serverHostDesktopReach, type ServerHostDesktopReach } from './server-host-health'
import { workspaceRouteExecutionHost } from './execution-host-scoped-rpc-client'
import { relayedServerState, serverRouteRpcClient } from './server-route-rpc-client'
import {
  useHostStatusGates,
  type HostStatusGates
} from '../../transport/connection/host-status-gates'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'

// Read reachability from the paired desktop and capabilities from the server; null server means local/SSH/folder workspaces.
export function useWorkspaceServer(args: {
  client: RpcClient | null
  connState: ConnectionState
  desktopCapabilities: readonly string[]
  /** The paired desktop's own gates, carried for screens nested in this server's scope. */
  desktopGates?: HostStatusGates | null
  executionHost: ExecutionHostId | undefined
  expectedPeerFingerprint?: string
}): {
  routeHost: ExecutionHostId | undefined | null
  server: {
    client: RpcClient | null
    state: ConnectionState
    name: string | null
    desktopReach: ServerHostDesktopReach | undefined
    managedOverSsh: boolean
    gates: HostStatusGates
    desktopCapabilities: readonly string[]
    desktopGates: HostStatusGates | null
  } | null
} {
  const { client, connState, desktopCapabilities, desktopGates = null, executionHost } = args
  const peer = args.expectedPeerFingerprint
  const supportsPeerRoutes = useWorkspacePeerRouteSupport()
  const routeHost =
    peer &&
    (!supportsPeerRoutes ||
      (executionHost?.startsWith('runtime:') &&
        !desktopCapabilities.includes(MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY)))
      ? null
      : workspaceRouteExecutionHost(client, desktopCapabilities, executionHost)
  const serverClient = useMemo(() => {
    const routed = client && routeHost ? serverRouteRpcClient(client, routeHost) : null
    return routed && peer ? peerBoundRpcClient(routed, peer) : routed
  }, [client, routeHost, peer])
  // The same feed the host list reads, so the desktop is not polled twice.
  // A workspace opened through the desktop keeps its route even once its server pairs directly.
  const hosts = useRelayHosts(routeHost ? client : null, desktopCapabilities, 'all')
  const lastRead = client && routeHost ? relayHostsFeed(client).getLastReadSnapshot() : null
  const listedHosts = hosts ?? lastRead
  const selectedHost = listedHosts?.find((entry) => entry.hostId === routeHost)
  const state = routeHost ? relayedServerState(connState, listedHosts, routeHost) : connState
  // Use the server’s own state and no desktop hostId so reconnect re-reads server gates without overwriting desktop identity.
  const gates = useHostStatusGates({ hostId: undefined, client: serverClient, connState: state })
  return {
    routeHost,
    server:
      routeHost === undefined
        ? null
        : {
            client: serverClient,
            state,
            name: selectedHost?.label ?? null,
            desktopReach: selectedHost ? serverHostDesktopReach(selectedHost) : undefined,
            managedOverSsh: selectedHost?.managedOverSsh === true,
            gates,
            desktopCapabilities,
            desktopGates
          }
  }
}
