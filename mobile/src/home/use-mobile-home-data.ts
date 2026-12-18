import { useRouter, useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  notifyManager,
  replaceEqualDeep,
  useQueries,
  useQueryClient,
  type QueryObserverResult
} from '@tanstack/react-query'
import { warmUpWebShell } from '../../modules/orca-mobile-web-shell/src/index'
import {
  countAgentsNeedingYouByHost,
  selectAgentsNeedingYou,
  type AgentListInput
} from '../agents/agent-list-rows'
import { useAgentActivityWrites } from '../agents/use-agent-activity-writes'
import { activityNeedsYouCount } from '../activity/activity-entries'
import { accountsSnapshotOptions } from '../accounts/accounts-snapshot-stream'
import type { AccountsSnapshot } from '../accounts/accounts-snapshot'
import {
  HOST_LIST_TARGET,
  homeWorktreeCountsKey,
  NO_HOST_LIST_INPUT
} from '../host-screen/catalog/host-list-queries'
import { useNow } from '../hooks/use-now'
import {
  loadMobileOnboardingSteps,
  mobileOnboardingDestination
} from '../onboarding/mobile-onboarding-plan'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { hostObserverOptions, type HostQuery } from '../query/host-query'
import { hostScopeKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeStatsQuery } from '../stats/home-stats-summary-read'
import { totalHomeStats, type HomeStatsRow } from '../stats/home-stats-total'
import { useHomeBots } from './bots/use-home-bots'
import { clearFeedPreviewLayout, recordFeedPreviewLayout } from './feed-preview-layout'
import { projectHomeHostConnections } from './home-host-connection-projection'
import { useHomeStoredCountsRestore } from './use-home-stored-counts-restore'
import { useHomeUnreachableHosts } from './use-home-unreachable-hosts'
import { useMobileHomeHostConnections } from './use-mobile-home-host-connections'
import { useHomeActiveAgents } from './use-home-active-agents'
import { hydrateHomeTabHosts } from './tabs/home-tab-host'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'
import { useHomeWorktreeInfo } from './use-home-wsl-agents'

export type MobileHomeData = ReturnType<typeof useMobileHomeData>

// A paired desktop with its client, or none while Home holds no connection to it (disconnected, never opened).
type HomeHost = { hostId: string; client: RpcClient | null }

// Home reads one of each per paired desktop. Reads stay on while a desktop connects: the connected edge
// re-reads them the moment it lands, with no render in between, and a read tried before it is refused at once.
const homeQueryOptions = <TData>(
  query: HostQuery<typeof NO_HOST_LIST_INPUT, TData>,
  host: HomeHost
) => hostObserverOptions(query, host.client, host.hostId, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

const EMPTY_HOST_CATALOG: HostCatalogEntry[] = []

export function useMobileHomeData() {
  const router = useRouter()
  const queryClient = useQueryClient()
  // Null until a catalog read succeeds so callers can tell an unauthoritative empty list from zero paired desktops.
  const [loadedHostCatalog, setLoadedHostCatalog] = useState<HostCatalogEntry[] | null>(null)
  const hostCatalog = loadedHostCatalog ?? EMPTY_HOST_CATALOG
  const hostCatalogAuthoritative = loadedHostCatalog !== null
  // Until the catalog read lands, an empty list says nothing; a paired user must not see first-run.
  const [hostCatalogLoaded, setHostCatalogLoaded] = useState(false)
  const onboardingCheckedRef = useRef(false)
  // Drives the agent clock and Home's reads; Home stays mounted under other screens.
  const [homeFocused, setHomeFocused] = useState(false)
  const hosts = useMemo(() => selectConnectableHostProfiles(hostCatalog), [hostCatalog])
  const connections = useMobileHomeHostConnections(hosts, hostCatalog)
  const { allClients, hostLastConnected, hostStates } = connections
  const allClientsRef = useRef(allClients)
  // Every paired desktop keeps its last counts and totals on Home, connected or not.
  const homeHosts = useMemo((): HomeHost[] => {
    const clients = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
    return hosts.map((host) => ({ hostId: host.id, client: clients.get(host.id) ?? null }))
  }, [hosts, allClients])
  // A read from before the desktop's latest connect, or from an earlier launch, can't vouch for agents or usage.
  const isLive = useCallback(
    (hostId: string, readAt: number): boolean => {
      const connectedAt = hostLastConnected[hostId]
      return connectedAt != null && readAt >= connectedAt
    },
    [hostLastConnected]
  )

  useHomeStoredCountsRestore(queryClient, hostCatalog)

  // A hidden Home reads nothing; coming back reads what went stale meanwhile.
  const worktreeInfo = useHomeWorktreeInfo(homeHosts, isLive, homeFocused, hostStates)
  const statsQueries = useMemo(
    () => homeHosts.map((host) => homeQueryOptions(homeStatsQuery, host)),
    [homeHosts]
  )
  const combineStats = useCallback(
    (results: QueryObserverResult<HomeStatsRow>[]): Record<string, HomeStatsRow> =>
      Object.fromEntries(homeHosts.map(({ hostId }, at) => [hostId, results[at]?.data])),
    [homeHosts]
  )
  const statsByHost = useQueries({
    queries: statsQueries,
    combine: combineStats,
    subscribed: homeFocused
  })
  const accountsQueries = useMemo(
    () => homeHosts.map(({ hostId }) => accountsSnapshotOptions(hostId)),
    [homeHosts]
  )
  // Usage is live: only a snapshot from this connection shows, never a stored or disconnected one.
  const combineAccounts = useCallback(
    (results: QueryObserverResult<AccountsSnapshot | null>[]): Record<string, AccountsSnapshot> => {
      const byHost: Record<string, AccountsSnapshot> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        if (
          result?.data &&
          hostStates[hostId] === 'connected' &&
          isLive(hostId, result.dataUpdatedAt)
        ) {
          byHost[hostId] = result.data
        }
      })
      return byHost
    },
    [homeHosts, hostStates, isLive]
  )
  const accountsByHost = useQueries({
    queries: accountsQueries,
    combine: combineAccounts,
    subscribed: homeFocused
  })

  const hasPairedHost = hosts.length > 0
  useEffect(() => {
    if (hasPairedHost) {
      warmUpWebShell()
    }
  }, [hasPairedHost])

  useEffect(() => {
    allClientsRef.current = allClients
  }, [allClients])

  useEffect(() => {
    void hydrateHomeTabHosts()
  }, [])

  useFocusEffect(
    useCallback(() => {
      let stale = false
      setHomeFocused(true)
      void loadHostCatalog()
        // A failed read proves nothing about the desktops; keep the ones already shown.
        .catch((): HostCatalogEntry[] | null => null)
        .then(async (catalog) => {
          if (stale) {
            return
          }
          setHostCatalogLoaded(true)
          if (!catalog) {
            return
          }
          // An unchanged list keeps its identity, so focusing Home again redraws nothing.
          setLoadedHostCatalog((previous) =>
            previous === null ? catalog : replaceEqualDeep(previous, catalog)
          )
          if (catalog.length === 0) {
            clearFeedPreviewLayout()
          } else {
            recordFeedPreviewLayout({ computerCount: catalog.length })
          }
          if (catalog.length === 0 || onboardingCheckedRef.current) {
            return
          }
          onboardingCheckedRef.current = true
          const steps = await loadMobileOnboardingSteps()
          if (!stale && steps.length > 0) {
            router.replace(mobileOnboardingDestination(steps))
          }
        })
      return () => {
        stale = true
        setHomeFocused(false)
      }
    }, [router])
  )

  const sortedHosts = useMemo(() => sortHostsByLastConnected(hosts), [hosts])
  const sortedHostCatalog = useMemo(() => sortHostsByLastConnected(hostCatalog), [hostCatalog])
  // One clock for every agent count, so Feed, the Agents badge and each desktop agree.
  const now = useNow(30_000, homeFocused)
  // A write's read is fresh, not one already out: that one may predate the write it must carry. The cached
  // rows stay its delta base, so the desktop answers with only what changed. Pull to refresh joins a read
  // already out instead, so it never cancels the one a write awaits.
  const refetchHostAgents = useCallback(
    async (hostId: string, cancelRefetch = true): Promise<void> => {
      const entry = allClientsRef.current.find((candidate) => candidate.hostId === hostId)
      if (entry?.client.getState() !== 'connected') {
        return
      }
      await queryClient
        .refetchQueries(
          { queryKey: homeWorktreeCountsKey(hostId), exact: true },
          { cancelRefetch, throwOnError: false }
        )
        .catch(() => undefined)
      // Resolves once observers hold the answer, so the write's guess isn't dropped a frame early.
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    },
    [queryClient]
  )
  const refreshAgents = useCallback(async (): Promise<void> => {
    // Pull-to-refresh redials hosts that are down (restarting backoff), never one mid-dial.
    for (const entry of allClientsRef.current) {
      const state = entry.client.getState()
      if (state === 'disconnected' || state === 'reconnecting') {
        entry.client.notifyForeground('app-resume')
      }
    }
    await Promise.all(
      allClientsRef.current.map(async (entry) => {
        if (entry.client.getState() !== 'connected') {
          return
        }
        // Pull-to-refresh also recovers missed active WSL relayHostRowsChanged notices or failed row reads.
        await Promise.all([
          refetchHostAgents(entry.hostId, false),
          queryClient.refetchQueries(
            { queryKey: [...hostScopeKey(entry.hostId), homeWslHostsQuery.family], type: 'active' },
            { cancelRefetch: false, throwOnError: false }
          ),
          queryClient.refetchQueries(
            {
              queryKey: [...hostScopeKey(entry.hostId), homeWslHostRowsQuery.family],
              type: 'active'
            },
            { cancelRefetch: false, throwOnError: false }
          )
        ])
      })
    )
  }, [queryClient, refetchHostAgents])
  const agentActivity = useAgentActivityWrites(allClients, refetchHostAgents)
  const { pendingActivity } = agentActivity
  const agentList = useMemo<AgentListInput>(
    () => ({
      hosts: sortedHosts,
      hostStates,
      worktreeInfo,
      now,
      pendingActivity
    }),
    [sortedHosts, hostStates, worktreeInfo, now, pendingActivity]
  )
  const agentsNeedingYou = useMemo(() => selectAgentsNeedingYou(agentList), [agentList])
  const needsYouByHost = useMemo(
    () => countAgentsNeedingYouByHost(agentsNeedingYou),
    [agentsNeedingYou]
  )
  const connectedHosts = useMemo(
    () => sortedHosts.filter((host) => hostStates[host.id] === 'connected'),
    [sortedHosts, hostStates]
  )
  const hostIds = useMemo(() => hosts.map((host) => host.id), [hosts])
  const stats = useMemo(() => totalHomeStats(statsByHost, hostIds), [statsByHost, hostIds])
  const hostConnections = useMemo(() => projectHomeHostConnections(allClients), [allClients])
  const { autoConnectHostIds, hostAttempts } = connections
  const unreachableHosts = useHomeUnreachableHosts(
    hosts,
    { autoConnectHostIds, hostAttempts, hostConnections, hostLastConnected, hostStates },
    now
  )
  // A desktop still dialing may yet connect; one Home never dials or gave up on won't.
  const hostsConnecting = hosts.some(
    (host) => hostStates[host.id] !== 'connected' && !unreachableHosts.has(host.id)
  )
  const { activeAgents, activePending } = useHomeActiveAgents(
    agentList,
    autoConnectHostIds,
    hostAttempts,
    unreachableHosts
  )
  const bots = useHomeBots({
    homeHosts,
    hosts: sortedHosts,
    hostStates,
    unreachableHosts,
    worktreeInfo,
    now,
    subscribed: homeFocused
  })

  // Activity's badge from these counts alone, so it shows before that tab reads any items.
  const activityNeedsYou = useMemo(
    () => activityNeedsYouCount(agentsNeedingYou, bots.rows),
    [agentsNeedingYou, bots.rows]
  )

  return {
    ...connections,
    activityNeedsYou,
    accountsByHost,
    applyAgentActivity: agentActivity.apply,
    activeAgents,
    activePending,
    bots,
    agentList,
    agentsNeedingYou,
    connectedHosts,
    hostCatalog,
    hostCatalogAuthoritative,
    hostCatalogLoaded,
    hostConnections,
    homeFocused,
    hostsConnecting,
    needsYouByHost,
    refreshAgents,
    router,
    setHostCatalog: setLoadedHostCatalog,
    sortedHostCatalog,
    sortedHosts,
    stats,
    unreachableHosts,
    worktreeInfo
  }
}
