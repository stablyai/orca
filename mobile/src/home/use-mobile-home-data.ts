import { useRouteHandoff } from '../navigation/route-handoff'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  replaceEqualDeep,
  useQueries,
  useQueryClient,
  type QueryObserverResult
} from '@tanstack/react-query'
import { warmUpWebShell } from './warm-up-web-shell'
import {
  countAgentsNeedingYouByHost,
  selectWaitingAgents,
  type AgentListInput
} from '../agents/agent-list-rows'
import { useThreadClock } from '../agents/threads/use-thread-clock'
import { useThreadWrites } from '../agents/threads/use-thread-writes'
import { useAgentActivityWrites } from '../agents/use-agent-activity-writes'
import {
  pruneActivityBotFilter,
  type ActivityBotFilterAuthority
} from '../activity/activity-bot-filter'
import { activityBotItemsQuery } from '../activity/activity-bot-items-query'
import { useActivityNeedsYou } from '../activity/use-activity-needs-you'
import { accountsSnapshotOptions } from '../accounts/accounts-snapshot-stream'
import type { AccountsSnapshot } from '../accounts/accounts-snapshot'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { loadHomeOnboardingSteps } from '../onboarding/home-onboarding'
import { mobileOnboardingDestination } from '../onboarding/mobile-onboarding-plan'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../host-catalog/host-catalog-selection'
import { loadHostCatalogWithAuthority } from '../host-catalog/host-store'
import { phoneAccount } from '../account/phone-account'
import { phoneComputers } from '../account/computers/phone-computers'
import {
  useAccountComputersRefresh,
  useHomeComputers,
  useReadOnFocus
} from '../account/computers/use-account-computers'
import type { HostCatalogEntry, HostCatalogRead } from '../host-catalog/host-profile'
import { hostObserverOptions, type HostQuery } from '../query/host-query'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeStatsQuery } from '../stats/home-stats-summary-read'
import { totalHomeStats, type HomeStatsRow } from '../stats/home-stats-total'
import type { HomeBots } from './bots/home-bot-rows'
import { placeKey } from './bots/home-bot-row-views'
import { useHomeBots } from './bots/use-home-bots'
import { useSettledBotsList } from './bots/use-settled-bots-list'
import { useAppInForeground } from './use-app-in-foreground'
import { botAskCount, feedAskRows } from './feed-ask-rows'
import { useFeedAsks } from './use-feed-asks'
import { clearFeedPreviewLayout, recordFeedPreviewLayout } from './feed-preview-layout'
import { projectHomeHostConnections } from './home-host-connection-projection'
import { useCalmHomeHostStates } from './use-calm-home-host-states'
import { useHomeStoredCountsRestore } from './use-home-stored-counts-restore'
import { useHomeUnreachableHosts } from './use-home-unreachable-hosts'
import { useMobileHomeHostConnections } from './use-mobile-home-host-connections'
import { useHomeAgentRefetch } from './use-home-agent-refetch'
import { useBotsLastAsks } from './use-bots-last-asks'
import { useHomeActiveAgents } from './use-home-active-agents'
import { useHomeAnswers } from './use-home-answers'
import { useHomeReadsVouch } from './use-home-reads-vouch'
import { hydrateHomeTabHosts } from './tabs/home-tab-host'
import { useHomeWorktreeInfo } from './use-home-wsl-agents'
import { useLeftQueuedMessages } from './use-left-queued-messages'
import { useKeptWorkspaces } from './workspaces/use-kept-workspaces'
import { useWorkspaceReadAhead } from './workspaces/use-workspace-read-ahead'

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

function normalizedActivityHostFilter(
  hostFilter: string | null | undefined,
  hosts: readonly { id: string }[]
): string | null {
  return hostFilter != null && hosts.some((host) => host.id === hostFilter) ? hostFilter : null
}

function activityFilterScopeKey(hostFilter: string | null, botFilter: readonly string[]): string {
  return JSON.stringify([hostFilter, [...botFilter].sort()])
}

function adoptHostCatalogState(
  previous: HostCatalogRead | null,
  read: HostCatalogRead
): HostCatalogRead {
  const catalog =
    previous === null ? read.catalog : replaceEqualDeep(previous.catalog, read.catalog)
  if (
    previous !== null &&
    previous.authoritative === read.authoritative &&
    catalog === previous.catalog
  ) {
    return previous
  }
  return { catalog, authoritative: read.authoritative }
}

const EMPTY_ACTIVITY_BOT_SELECTION: readonly string[] = []

function usePruneActivityBotFilter(input: {
  hostCatalogAuthoritative: boolean
  hostCatalog: readonly { id: string; lastKnownInstallationId?: string }[]
  bots: HomeBots
  hostStates: Readonly<Record<string, ConnectionState>>
  unreachableHosts: ReadonlySet<string>
  selectedKeys?: readonly string[]
}): void {
  const { hostCatalogAuthoritative, hostCatalog, bots, hostStates, unreachableHosts } = input
  const selectedKeys = input.selectedKeys ?? EMPTY_ACTIVITY_BOT_SELECTION
  const pairedHostIds = useMemo(() => new Set(hostCatalog.map((host) => host.id)), [hostCatalog])
  const pairedHostByInstallation = useMemo(() => {
    const byInstallation = new Map<string, string>()
    for (const entry of bots.computers) {
      if (entry.installationId) {
        byInstallation.set(entry.installationId, entry.pairedHostId)
      }
    }
    for (const host of hostCatalog) {
      if (host.lastKnownInstallationId) {
        byInstallation.set(host.lastKnownInstallationId, host.id)
      }
    }
    return byInstallation
  }, [bots.computers, hostCatalog])
  const authority = useMemo((): ActivityBotFilterAuthority => {
    const authoritativePlaces = new Set<string>()
    const authoritativeBotKeys = new Set<string>()
    for (const entry of bots.computers) {
      if (
        entry.mode !== 'live' ||
        entry.readFailed === true ||
        entry.answer.kind !== 'bots' ||
        !entry.answer.enabled ||
        hostStates[entry.pairedHostId] !== 'connected' ||
        unreachableHosts.has(entry.pairedHostId)
      ) {
        continue
      }
      const place = placeKey(entry)
      authoritativePlaces.add(place)
      for (const bot of entry.answer.bots) {
        authoritativeBotKeys.add(`${place}\nbot:${bot.id}`)
      }
    }
    return {
      hostCatalogAuthoritative,
      pairedHostIds,
      authoritativePlaces,
      authoritativeBotKeys,
      pairedHostByInstallation
    }
  }, [
    hostCatalogAuthoritative,
    pairedHostIds,
    pairedHostByInstallation,
    bots.computers,
    hostStates,
    unreachableHosts
  ])
  useEffect(() => {
    pruneActivityBotFilter(authority)
  }, [authority, selectedKeys])
}

export function useMobileHomeData(options?: {
  readAllBotAsks?: boolean
  activityFilters?: { hostFilter: string | null; botFilter: readonly string[] }
}) {
  const router = useRouteHandoff()
  const queryClient = useQueryClient()
  // Null until a catalog read succeeds so callers can tell an unauthoritative empty list from zero paired desktops.
  const [loadedHostCatalog, setLoadedHostCatalog] = useState<HostCatalogRead | null>(null)
  const hostCatalog = useHomeComputers(loadedHostCatalog?.catalog ?? EMPTY_HOST_CATALOG)
  const hostCatalogAuthoritative = loadedHostCatalog !== null
  const hostCatalogPruneAuthoritative = loadedHostCatalog?.authoritative === true
  // Until the catalog read lands, an empty list says nothing; a paired user must not see first-run.
  const [hostCatalogLoaded, setHostCatalogLoaded] = useState(false)
  const onboardingCheckedRef = useRef(false)
  // Drives the agent clock and Home's reads; Home stays mounted under other screens.
  const [homeFocused, setHomeFocused] = useState(false)
  useAccountComputersRefresh(homeFocused, hostCatalog.length === 0)
  const hosts = useMemo(() => selectConnectableHostProfiles(hostCatalog), [hostCatalog])
  const connections = useMobileHomeHostConnections(hosts, hostCatalog)
  const { allClients, hostLastConnected, hostStates: rawHostStates } = connections
  const hostConnections = useMemo(() => projectHomeHostConnections(allClients), [allClients])
  // Calm transient drops and background suspension before Home's rows, agents, and Tasks project them.
  const hostStates = useCalmHomeHostStates(rawHostStates, hostLastConnected, hostConnections)
  const allClientsRef = useRef(allClients)
  // Every paired desktop keeps its last counts and totals on Home, connected or not.
  const homeHosts = useMemo((): HomeHost[] => {
    const clients = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
    return hosts.map((host) => ({ hostId: host.id, client: clients.get(host.id) ?? null }))
  }, [hosts, allClients])
  const isLive = useHomeReadsVouch(hostStates, hostLastConnected, homeFocused)

  useHomeStoredCountsRestore(queryClient, loadedHostCatalog?.catalog ?? EMPTY_HOST_CATALOG)

  // A hidden Home reads nothing; coming back reads what went stale meanwhile.
  const worktreeInfo = useHomeWorktreeInfo(homeHosts, isLive, homeFocused, hostStates)
  const keptWorkspaces = useKeptWorkspaces(worktreeInfo)
  useLeftQueuedMessages({ allClients, hostLastConnected, worktreeInfo, focused: homeFocused })
  useWorkspaceReadAhead(allClients, worktreeInfo, homeFocused)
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
  // Usage is live: a stored or disconnected snapshot never shows.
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

  const adoptHostCatalog = useCallback((read: HostCatalogRead) => {
    setLoadedHostCatalog((previous) => adoptHostCatalogState(previous, read))
  }, [])

  useReadOnFocus(
    useCallback(() => {
      let stale = false
      let readingSteps = false
      const signInKey = phoneAccount.signInKey()
      // Revalidate cached bot items on Home focus so unseen relayed count changes refresh on return.
      void queryClient.invalidateQueries({
        queryKey: ['orca'],
        predicate: ({ queryKey }) => queryKey[2] === activityBotItemsQuery.family,
        refetchType: 'none'
      })
      setHomeFocused(true)
      void loadHostCatalogWithAuthority()
        // A failed read proves nothing about the desktops; keep the ones already shown.
        .catch((): HostCatalogRead | null => null)
        .then(async (read) => {
          if (stale) {
            return
          }
          setHostCatalogLoaded(true)
          if (!read) {
            setLoadedHostCatalog((previous) =>
              previous === null || !previous.authoritative
                ? previous
                : { ...previous, authoritative: false }
            )
            return
          }
          adoptHostCatalog(read)
          const { catalog } = read
          if (catalog.length === 0) {
            clearFeedPreviewLayout()
          } else {
            recordFeedPreviewLayout({ computerCount: catalog.length })
          }
          if (catalog.length === 0 || onboardingCheckedRef.current) {
            return
          }
          onboardingCheckedRef.current = true
          readingSteps = true
          const steps = await loadHomeOnboardingSteps()
          readingSteps = false
          if (!stale && steps.length > 0) {
            router.replace(mobileOnboardingDestination(steps))
          }
        })
      return () => {
        stale = true
        // Another sign-in reads again at once, and is to ask for the steps too.
        if (readingSteps && phoneAccount.signInKey() !== signInKey) {
          onboardingCheckedRef.current = false
        }
        setHomeFocused(false)
      }
    }, [adoptHostCatalog, queryClient, router])
  )

  const sortedHosts = useMemo(() => sortHostsByLastConnected(hosts), [hosts])
  const sortedHostCatalog = useMemo(() => sortHostsByLastConnected(hostCatalog), [hostCatalog])
  // One clock for every agent count, so Feed, the Agents badge and each desktop agree.
  const now = useThreadClock(homeFocused)
  const {
    refreshAgents,
    refreshFeed: refreshHosts,
    refetchWrittenAgents,
    refetchThreads
  } = useHomeAgentRefetch(allClientsRef)
  const refreshFeed = useCallback(async () => {
    await Promise.all([refreshHosts(), phoneComputers.refresh()])
  }, [refreshHosts])
  const agentActivity = useAgentActivityWrites(allClients, refetchWrittenAgents)
  const { pendingActivity } = agentActivity
  const { pendingThreads, change: changeThread } = useThreadWrites(allClients, refetchThreads)
  const agentList = useMemo<AgentListInput>(
    () => ({
      hosts: sortedHosts,
      hostStates,
      worktreeInfo,
      now,
      pendingActivity,
      pendingThreads
    }),
    [sortedHosts, hostStates, worktreeInfo, now, pendingActivity, pendingThreads]
  )
  const connectedHosts = useMemo(
    () => sortedHosts.filter((host) => hostStates[host.id] === 'connected'),
    [sortedHosts, hostStates]
  )
  const hostIds = useMemo(() => hosts.map((host) => host.id), [hosts])
  const stats = useMemo(() => totalHomeStats(statsByHost, hostIds), [statsByHost, hostIds])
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
  const waitingAgents = useMemo(() => selectWaitingAgents(agentList), [agentList])
  // A computer still redialing keeps its count; one Home gave up on keeps only its rows on Feed.
  const agentsNeedingYou = useMemo(
    () => waitingAgents.filter((row) => !unreachableHosts.has(row.hostId)),
    [waitingAgents, unreachableHosts]
  )
  const needsYouByHost = useMemo(
    () => countAgentsNeedingYouByHost(agentsNeedingYou),
    [agentsNeedingYou]
  )
  const answers = useHomeAnswers(agentList)
  const { activeAgents, activePending } = useHomeActiveAgents(
    agentList,
    autoConnectHostIds,
    hostAttempts,
    unreachableHosts,
    hostCatalogLoaded
  )
  const bots = useHomeBots({
    homeHosts,
    hosts: sortedHosts,
    hostStates,
    unreachableHosts,
    worktreeInfo,
    now,
    subscribed: homeFocused,
    isLive
  })
  usePruneActivityBotFilter({
    hostCatalogAuthoritative: hostCatalogPruneAuthoritative,
    hostCatalog,
    bots,
    hostStates,
    unreachableHosts,
    selectedKeys: options?.activityFilters?.botFilter
  })

  const lastAskingBots = useBotsLastAsks(bots.rows, hostStates)
  const askingBots = useMemo(
    () => lastAskingBots.filter((row) => !unreachableHosts.has(row.pairedHostId)),
    [lastAskingBots, unreachableHosts]
  )
  const needsYou = useFeedAsks({
    agents: waitingAgents,
    bots: lastAskingBots,
    away: unreachableHosts,
    clients: allClients,
    active: homeFocused,
    now,
    ...(options?.readAllBotAsks ? { maxItemBots: null } : {})
  })
  // Omit unfetchedItemsByBot; needsYou.unfetchedAsks already counts every bot's unread items.
  const botAsks = useMemo(
    () => botAskCount(feedAskRows(needsYou.asks, bots.rows)) + needsYou.unfetchedAsks,
    [needsYou.asks, needsYou.unfetchedAsks, bots.rows]
  )
  const activityFilters = options?.activityFilters
  const activityHostFilter = normalizedActivityHostFilter(activityFilters?.hostFilter, sortedHosts)
  const activityBotFilter = activityFilters?.botFilter ?? EMPTY_ACTIVITY_BOT_SELECTION
  const activityFilterScope = activityFilterScopeKey(activityHostFilter, activityBotFilter)
  const activityNeedsYou = useActivityNeedsYou({
    agents: agentsNeedingYou,
    botRows: askingBots,
    clients: allClients,
    subscribed: homeFocused,
    now,
    filters: { hostFilter: activityHostFilter, botFilter: activityBotFilter }
  })
  const watching = useAppInForeground(homeFocused)
  const { asks, askingBotIds, unfetchedItemsByBot } = needsYou
  const liveBotsList = useMemo(
    () => ({
      bots,
      asks,
      askingBotIds,
      unfetchedItemsByBot,
      now,
      botAsks,
      activityNeedsYou,
      activityFilterScope
    }),
    [
      bots,
      asks,
      askingBotIds,
      unfetchedItemsByBot,
      now,
      botAsks,
      activityNeedsYou,
      activityFilterScope
    ]
  )
  const settledBotsList = useSettledBotsList({
    current: liveBotsList,
    scope: bots.scope,
    settled: hostCatalogLoaded && bots.settled,
    loading: needsYou.loading,
    watching
  })
  const shownActivityNeedsYou =
    settledBotsList === null
      ? 0
      : settledBotsList.activityFilterScope === activityFilterScope
        ? settledBotsList.activityNeedsYou
        : activityNeedsYou

  return {
    ...connections,
    hostStates,
    activityNeedsYou: shownActivityNeedsYou,
    needsYou,
    /** The Bots tab's badge: the asks its Needs you lists. */
    botAsks: settledBotsList?.botAsks ?? 0,
    /** What the Bots tab lists; `bots` itself is always the live answer. */
    botsList: settledBotsList ?? liveBotsList,
    botsListReady: settledBotsList !== null,
    accountsByHost,
    applyAgentActivity: agentActivity.apply,
    changeThread,
    activeAgents,
    activePending,
    answers,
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
    keptWorkspaces,
    needsYouByHost,
    refreshAgents,
    refreshFeed,
    router,
    setHostCatalog: adoptHostCatalog,
    sortedHostCatalog,
    sortedHosts,
    stats,
    unreachableHosts,
    worktreeInfo
  }
}
