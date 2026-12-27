import { useCallback, useEffect, useMemo } from 'react'
import { hashKey, useQueries, useQueryClient } from '@tanstack/react-query'
import type { QueryClient, QueryObserverResult } from '@tanstack/react-query'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { hostObserverOptions } from '../query/host-query'
import type { HostQueryKey } from '../query/host-query-key'
import { useDirectPairingInstallations } from '../host-descriptors/direct-pairing-installations'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeWorktreeInfo, type HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import {
  homeWorktreeCountsQuery,
  type HomeWorktreeCounts
} from '../worktree/catalog/home-host-worktree-fetch'
import { homeWorktreeRead } from './home-worktree-read'
import { withoutEmptyChatRows } from '../worktree/row-presentation/worktree-host-row-identity'
import { pickHomeWslHosts, withWslHostAgents, type HomeWslHostRows } from './home-wsl-host-agents'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'

const previousKeys = new WeakMap<QueryClient, HostQueryKey[]>()

type HomeHost = { hostId: string; client: RpcClient | null }

/** Each desktop's own worktree info from its counts read, with its own WSL hosts' agents added. */
export function useHomeWorktreeInfo(
  homeHosts: readonly HomeHost[],
  isLive: (hostId: string, readAt: number) => boolean,
  subscribed: boolean,
  hostStates: Readonly<Record<string, ConnectionState>>
): Readonly<Record<string, HostWorktreeInfo>> {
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

/** Adds each desktop's WSL hosts' agents, read only while focused and after a row notice; no unwatch. */
export function useHomeWslAgents(
  homeHosts: readonly HomeHost[],
  isLive: (hostId: string, readAt: number) => boolean,
  subscribed: boolean,
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  hostStates: Readonly<Record<string, ConnectionState>>
): Readonly<Record<string, HostWorktreeInfo>> {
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
        pick.host.wsl
          ? { wslInstall: pick.host.installationId ?? null, runtime: pick.host.runtimeId ?? null }
          : NO_HOST_LIST_INPUT
      )
    )
  }, [homeHosts, picks])
  const combineRows = useCallback(
    (results: QueryObserverResult<HomeWslHostRows>[]) =>
      picks.map((pick, at) => {
        const result = results[at]
        if (!result?.data || !isLive(pick.desktopHostId, result.dataUpdatedAt)) {
          return undefined
        }
        const data = result.data
        if (typeof data === 'string' || (!result.isError && pick.host.sleepAwareEmptyChats)) {
          return data
        }
        const worktrees = withoutEmptyChatRows(data.worktrees)
        return worktrees === data.worktrees ? data : { ...data, worktrees }
      }),
    [picks, isLive]
  )
  const rows = useQueries({ queries: rowQueries, combine: combineRows, subscribed })
  // WSL rows stay fresh indefinitely. Retire them when the host disappears or restarts.
  const cache = useQueryClient()
  useEffect(() => {
    const previous = previousKeys.get(cache) ?? []
    const held = previous.filter((key) => !reads[key[1]] && cache.getQueryState(key))
    const current = [...held, ...rowQueries.map(({ queryKey }) => queryKey)]
    const live = new Set(current.map(hashKey))
    for (const queryKey of previous) {
      if ('wslInstall' in queryKey[4] && !live.has(hashKey(queryKey))) {
        cache.removeQueries({ queryKey, exact: true })
      }
    }
    previousKeys.set(cache, current)
  }, [cache, rowQueries, reads])
  const pairings = useDirectPairingInstallations()
  return useMemo(
    () => withWslHostAgents(worktreeInfo, picks, rows, { pairings, hostStates }),
    [worktreeInfo, picks, rows, pairings, hostStates]
  )
}
