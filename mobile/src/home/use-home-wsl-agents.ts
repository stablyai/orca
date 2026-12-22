import { useCallback, useMemo } from 'react'
import { useQueries, useQueryClient, type QueryObserverResult } from '@tanstack/react-query'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { hostQueryKey } from '../query/host-query-key'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  hostRepoLabelsQuery,
  type HostRepoLabels
} from '../host-screen/catalog/host-list-queries'
import { hostObserverOptions } from '../query/host-query'
import { useDirectPairingInstallations } from '../host-descriptors/direct-pairing-installations'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeWorktreeInfo, type HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import {
  homeWorktreeCountsQuery,
  type HomeWorktreeCounts
} from '../worktree/catalog/home-host-worktree-fetch'
import { homeWorktreeRead } from './home-worktree-read'
import { pickHomeWslHosts, withWslHostAgents, type HomeWslHostRows } from './home-wsl-host-agents'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'

type HomeHost = { hostId: string; client: RpcClient | null }

/** Home's counts and agents, with the routes used to identify each execution host. */
export function useHomeWorktreeInfo(
  homeHosts: readonly HomeHost[],
  isLive: (hostId: string, readAt: number) => boolean,
  subscribed: boolean,
  hostStates: Readonly<Record<string, ConnectionState>>
) {
  const countsQueries = useMemo(
    () =>
      homeHosts.map((host) =>
        hostObserverOptions(
          homeWorktreeCountsQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [homeHosts]
  )
  const combineCounts = useCallback(
    (results: QueryObserverResult<HomeWorktreeCounts>[]): Record<string, HostWorktreeInfo> => {
      const byHost: Record<string, HostWorktreeInfo> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        const info = result && homeWorktreeInfo(hostId, homeWorktreeRead(result), isLive)
        if (info) {
          byHost[hostId] = info
        }
      })
      return byHost
    },
    [homeHosts, isLive]
  )
  const own = useQueries({ queries: countsQueries, combine: combineCounts, subscribed })
  return useHomeWslAgents(homeHosts, isLive, subscribed, own, hostStates)
}

/** Adds the relayed hosts Home already reads for each desktop. */
export function useHomeWslAgents(
  homeHosts: readonly HomeHost[],
  isLive: (hostId: string, readAt: number) => boolean,
  subscribed: boolean,
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  hostStates: Readonly<Record<string, ConnectionState>>
) {
  const hostQueries = useMemo(
    () =>
      homeHosts.map((host) =>
        hostObserverOptions(
          homeWslHostsQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [homeHosts]
  )
  // Only a read on the desktop's current connection lists its hosts.
  const combineHosts = useCallback(
    (results: QueryObserverResult<readonly MobileRelayHost[]>[]) => {
      const byDesktop: Record<string, readonly MobileRelayHost[] | undefined> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        byDesktop[hostId] =
          result?.data && isLive(hostId, result.dataUpdatedAt) ? result.data : undefined
      })
      return byDesktop
    },
    [homeHosts, isLive]
  )
  const reads = useQueries({ queries: hostQueries, combine: combineHosts, subscribed })
  const picks = useMemo(
    () =>
      pickHomeWslHosts(
        homeHosts.map((host) => host.hostId),
        reads
      ),
    [homeHosts, reads]
  )
  const rowQueries = useMemo(() => {
    const clients = new Map(homeHosts.map((host) => [host.hostId, host.client]))
    return picks.map((pick) =>
      hostObserverOptions(
        homeWslHostRowsQuery,
        clients.get(pick.desktopHostId) ?? null,
        pick.desktopHostId,
        { exec: pick.host.hostId },
        NO_HOST_LIST_INPUT
      )
    )
  }, [homeHosts, picks])
  const combineRows = useCallback(
    (results: QueryObserverResult<HomeWslHostRows>[]) =>
      picks.map((pick, at) => {
        const result = results[at]
        return result?.data && isLive(pick.desktopHostId, result.dataUpdatedAt)
          ? result.data
          : undefined
      }),
    [picks, isLive]
  )
  const rows = useQueries({ queries: rowQueries, combine: combineRows, subscribed })
  const pairings = useDirectPairingInstallations()
  const queryClient = useQueryClient()
  return useMemo(
    () => ({
      worktreeInfo: withWslHostAgents(worktreeInfo, picks, rows, { pairings, hostStates }),
      agentHostDetails(computerId: string, id: ExecutionHostId) {
        if (id === 'local') {
          return pairings.get(computerId)
        }
        if (id.startsWith('runtime:')) {
          return picks.find((pick) => pick.desktopHostId === computerId && pick.host.hostId === id)
            ?.host
        }
        // Reuse cached SSH labels without starting the workspace list's reads.
        const { family } = hostRepoLabelsQuery
        const key = hostQueryKey(computerId, family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
        const labels = queryClient.getQueryData<HostRepoLabels>(key)?.hostLabels
        return { label: labels?.find(([hostId]) => hostId === id)?.[1] }
      }
    }),
    [worktreeInfo, picks, rows, pairings, hostStates, queryClient]
  )
}
