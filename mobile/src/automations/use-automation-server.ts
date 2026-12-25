import { useMemo } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { reachableServerClients } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useRelayHosts } from '../worktree/execution-hosts/relay-hosts-feed'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** The relayed server an Automations screen acts on. One this phone also pairs with directly is
 *  left out of the listed servers, but an open selection keeps it, still reached through the desktop. */
export function useAutomationServer(args: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
  authority: string
  listed: readonly MobileRelayHost[] | null
  listedClients: ReadonlyMap<ExecutionHostId, RpcClient>
}): { server: MobileRelayHost | undefined; hidden: boolean; client: RpcClient | null } {
  const { client, hostCapabilities, authority, listed, listedClients } = args
  const listedServer = listed?.find((server) => server.hostId === authority)
  const all = useRelayHosts(
    authority !== 'paired' && !listedServer ? client : null,
    hostCapabilities,
    'all'
  )
  const hiddenServer = listedServer ? undefined : all?.find((server) => server.hostId === authority)
  const hiddenClient = useMemo(
    () =>
      hiddenServer
        ? (reachableServerClients(client, hostCapabilities, [hiddenServer]).get(
            hiddenServer.hostId
          ) ?? null)
        : null,
    // Scoped clients are cached per host, so a rebuild returns the same client and nothing reloads.
    [client, hostCapabilities, hiddenServer]
  )
  if (listedServer) {
    return {
      server: listedServer,
      hidden: false,
      client: listedClients.get(listedServer.hostId) ?? null
    }
  }
  return { server: hiddenServer, hidden: hiddenServer !== undefined, client: hiddenClient }
}
