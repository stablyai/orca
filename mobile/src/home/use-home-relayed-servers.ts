import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostProfile } from '../host-catalog/host-profile'
import {
  directPairingInstallationIds,
  useDirectPairingInstallations
} from '../host-descriptors/direct-pairing-installations'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { defineHostQuery, hostObserverOptions } from '../query/host-query'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readDesktopRelayedServers } from '../worktree/execution-hosts/desktop-relayed-servers'
import { homeRelayedServers, type HomeRelayedServer } from './home-relayed-servers'
import { HOME_WSL_REFRESH_FLOOR_MS } from './home-wsl-host-queries'

/** A desktop's other servers for Home's computer rows; a failed read keeps the last list. */
export const homeRelayedServersQuery = defineHostQuery<
  typeof NO_HOST_LIST_INPUT,
  readonly MobileRelayHost[]
>({
  family: 'relayHosts.homeRelayedServers',
  // Shares the desktop's relay-hosts feed, so this adds no read beyond the host list's own.
  fetch: async (client, _target, _input, previous) =>
    (await readDesktopRelayedServers(client)) ?? previous ?? [],
  staleTime: HOME_WSL_REFRESH_FLOOR_MS,
  gcTime: Infinity,
  refetchOnWindowFocus: true,
  signal: { events: ['relayHostsChanged'], floorMs: HOME_WSL_REFRESH_FLOOR_MS }
})

type HomeHost = { hostId: string; client: RpcClient | null }

/** Servers reachable through a paired desktop, each once, as their own rows on Home. */
export function useHomeRelayedServers(args: {
  homeHosts: readonly HomeHost[]
  hosts: readonly Pick<HostProfile, 'id' | 'name' | 'personalName'>[]
  hostStates: Readonly<Record<string, ConnectionState>>
  isLive: (hostId: string, readAt: number) => boolean
  subscribed: boolean
}): HomeRelayedServer[] {
  const { homeHosts, hosts, hostStates, isLive } = args
  const reads = useQueries({
    queries: homeHosts.map((host) =>
      hostObserverOptions(
        homeRelayedServersQuery,
        host.client,
        host.hostId,
        HOST_LIST_TARGET,
        NO_HOST_LIST_INPUT
      )
    ),
    combine: (results: QueryObserverResult<readonly MobileRelayHost[]>[]) =>
      results.map((result) => ({ data: result.data, readAt: result.dataUpdatedAt })),
    subscribed: args.subscribed
  })
  // Redraws once a direct pairing connects and names its server, which then lists under it alone.
  useDirectPairingInstallations()
  const names = new Map(hosts.map((host) => [host.id, host.personalName ?? host.name]))
  return homeRelayedServers(
    homeHosts.map(({ hostId }, at) => {
      const read = reads[at]
      return {
        hostId,
        name: names.get(hostId) ?? hostId,
        live:
          hostStates[hostId] === 'connected' && read !== undefined && isLive(hostId, read.readAt),
        servers: read?.data
      }
    }),
    (viaHostId) => new Set(directPairingInstallationIds(viaHostId))
  )
}
