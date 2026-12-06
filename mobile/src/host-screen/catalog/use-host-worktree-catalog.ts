import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  startHostWorktreeRefresh,
  type BotsChangeScope
} from '../../worktree/execution-hosts/host-worktree-refresh'
import type { HostSidebarFeedTriggers } from '../sidebar-feed/host-sidebar-feed-connection'
import { retainLiveSleptWorktreeIdentities } from '../../worktree/row-presentation/worktree-host-row-identity'
import { useDisplayedWorktreeCatalog } from './use-displayed-worktree-catalog'
import type { WorktreeCatalogModalAnswer } from './host-worktree-display'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import { isTerminalWorktreePageBound } from '../../worktree/catalog/worktree-catalog-read-error'
import { hostWorktreeCatalogLoad, useHostWorktreeCatalogLoad } from './host-worktree-catalog-load'
import type { HostScreenState } from '../use-host-screen-state'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  listedServerWorkspaces,
  NO_SERVER_WORKSPACES
} from '../../worktree/execution-hosts/server-workspaces'
import { relayHostsFeed, useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'
import { useHostQuery } from '../../query/host-query'
import { hostScopeKey } from '../../query/host-query-key'
import { refetchHostQueryAfterInFlight } from '../../query/host-event-router'
import {
  isHostListQuery,
  HOST_LIST_BACKSTOP_POLL_MS,
  HOST_LIST_POLL_MS,
  HOST_LIST_TARGET,
  hostRepoCatalogKey,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery,
  hostWorktreeCatalogKey,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from './host-list-queries'

export function useHostWorktreeCatalog(args: {
  client: RpcClient | null
  connState: ConnectionState
  embedded: boolean
  hostCapabilities: readonly string[]
  // Whether the host answered its status: capabilities are unknown, not absent, until it has.
  hostStatusReadable: boolean
  hostId: string | undefined
  sidebarFeed: HostSidebarFeedTriggers | null
  state: HostScreenState
  syncViewSettingsFromDesktop: (options?: { resend?: boolean }) => Promise<void>
  onBotsChanged?: (scope: BotsChangeScope) => void
}) {
  const {
    client,
    connState,
    embedded,
    hostCapabilities,
    hostStatusReadable,
    hostId,
    sidebarFeed,
    state,
    syncViewSettingsFromDesktop,
    onBotsChanged
  } = args
  const { clientRef, setServerWorkspaces, setSleptIds } = state
  const queryClient = useQueryClient()
  // Embedded sidebars never receive route focus; a routed list reads only while it is on top.
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      // Focus must probe half-open sockets without suspending healthy relay sessions; state-dependent focus callbacks would defeat reconnect backoff.
      clientRef.current?.notifyForeground('focus')
      return () => setFocused(false)
    }, [])
  )
  const subscribed = embedded || focused

  const host = { hostId: hostId ?? '', client }
  // The host's sidebar feed replaces the poll: its notices say when a row changed.
  const pollMs = sidebarFeed ? false : HOST_LIST_POLL_MS
  const load = useHostWorktreeCatalogLoad(client, hostId ?? '')
  const terminalAtConnection =
    !!client &&
    load.failure?.connection === pageConnectionStamp(client) &&
    isTerminalWorktreePageBound(load.failure.error)
  const catalog = useHostQuery(
    hostWorktreeCatalogQuery,
    host,
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    {
      enabled: !!hostId,
      subscribed,
      refetchInterval: terminalAtConnection
        ? false
        : pollMs && hostCapabilities.includes(WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY)
          ? HOST_LIST_BACKSTOP_POLL_MS
          : pollMs
    }
  )
  // An older desktop or shell lists no server rows, rather than rows that could not open.
  const relays = client !== null && relaysToServers(client, hostCapabilities)
  // Until the host's status is read, stored server rows paint and nothing reads them.
  const relaysRuledOut = hostStatusReadable && !relays
  // Held while server rows poll, so a desktop that announces host changes isn't asked for its hosts on every poll.
  const announcesHosts = hostCapabilities.includes(
    MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
  )
  // Its listing also re-applies server rows when only the servers this phone pairs with change.
  const listedRelayHosts = useRelayHosts(
    subscribed && relays && announcesHosts ? client : null,
    hostCapabilities
  )
  const servers = useHostQuery(
    hostServerWorkspacesQuery,
    host,
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(hostStatusReadable ? hostCapabilities : null),
    // Execution hosts' notices are not relayed, so server rows keep the full poll.
    { enabled: !!hostId && relays, subscribed, refetchInterval: pollMs }
  )

  // Only the still-open sheet can authorize its own refresh to replace the held display.
  const [modal, setModal] = useState<{
    hostId: string | undefined
    open: boolean
    token: symbol
    answer?: WorktreeCatalogModalAnswer
  }>(() => ({ hostId, open: state.showNewWorktree, token: Symbol() }))
  if (modal.hostId !== hostId || modal.open !== state.showNewWorktree) {
    setModal({ hostId, open: state.showNewWorktree, token: Symbol() })
  }
  const { token: modalToken, answer: modalAnswer } = modal
  const modalTokenRef = useRef(modalToken)
  useLayoutEffect(() => {
    modalTokenRef.current = modalToken
  }, [modalToken])
  const mountAdmitted = useDisplayedWorktreeCatalog({
    catalog,
    client,
    connState,
    hostId,
    state,
    load,
    modalAnswer
  })
  useEffect(() => {
    if (servers.data && !relaysRuledOut) {
      // The read just refreshed the feed, which knows which servers this phone pairs with directly.
      const listed = client ? relayHostsFeed(client).getSnapshot() : null
      setServerWorkspaces(listedServerWorkspaces(servers.data, listed))
      const confirmed = servers.data.worktrees
      setSleptIds((prev) => retainLiveSleptWorktreeIdentities(prev, confirmed, true))
    } else if (!relays) {
      // Also drops a previous host's rows when the sidebar switches to one with none stored.
      setServerWorkspaces(NO_SERVER_WORKSPACES)
    }
    // An unchanged reply keeps its reference, but still confirms which slept rows woke.
  }, [client, listedRelayHosts, relays, relaysRuledOut, servers.data, servers.dataUpdatedAt])

  const fetchWorktrees = useCallback(
    async (options: { allowDuringModal?: boolean } = {}) => {
      if (!hostId) {
        return
      }
      const query = queryClient
        .getQueryCache()
        .find({ queryKey: hostWorktreeCatalogKey(hostId), exact: true })
      if (!query) {
        return
      }
      if (options.allowDuringModal) {
        const ownerToken = modalTokenRef.current
        const match = { queryKey: query.queryKey, exact: true }
        await queryClient.cancelQueries(match)
        const connection = client ? pageConnectionStamp(client) : undefined
        const before = query.state
        const clearIntent = client && hostWorktreeCatalogLoad(client, hostId).requestIntent('retry')
        try {
          await queryClient.refetchQueries({ ...match, type: 'active' })
        } finally {
          clearIntent?.()
        }
        const { dataUpdateCount, errorUpdateCount } = query.state
        if (
          clientRef.current === client &&
          (!client || pageConnectionStamp(client) === connection) &&
          (dataUpdateCount > before.dataUpdateCount || errorUpdateCount > before.errorUpdateCount)
        ) {
          const answer = { hostId, connection, dataUpdateCount, errorUpdateCount }
          setModal((current) =>
            current.open && current.token === ownerToken ? { ...current, answer } : current
          )
        }
        return
      }
      // After any read in flight: it may predate the change this read is for.
      refetchHostQueryAfterInFlight(queryClient, query)
    },
    [client, clientRef, hostId, queryClient]
  )

  const startWorktreeRefresh = useCallback(() => {
    if (!client || connState !== 'connected') {
      return
    }
    return startHostWorktreeRefresh({
      client,
      refreshWorktrees: () => void fetchWorktrees(),
      syncViewSettings: syncViewSettingsFromDesktop,
      sidebarFeed,
      appState: AppState,
      onBotsChanged
    })
  }, [client, connState, fetchWorktrees, syncViewSettingsFromDesktop, sidebarFeed, onBotsChanged])

  useFocusEffect(
    useCallback(
      () => (embedded ? undefined : startWorktreeRefresh()),
      [embedded, startWorktreeRefresh]
    )
  )

  // Embedded sidebars never receive route focus; start their refresh lifecycle on mount.
  useEffect(() => (embedded ? startWorktreeRefresh() : undefined), [embedded, startWorktreeRefresh])

  // A read stuck on a replaced client must not hold the list back: TanStack joins a read in flight.
  const readClientRef = useRef(client)
  useEffect(() => {
    const replaced = readClientRef.current !== null && readClientRef.current !== client
    readClientRef.current = client
    if (!replaced || !hostId) {
      return
    }
    const hostList = { queryKey: hostScopeKey(hostId), predicate: isHostListQuery }
    void queryClient
      .cancelQueries(hostList)
      .then(() => queryClient.refetchQueries({ ...hostList, type: 'active' }))
  }, [client, hostId, queryClient])

  const [refreshing, setRefreshing] = useState(false)
  const [refreshGeneration, setRefreshGeneration] = useState(0)
  const refresh = useCallback(
    async (intent: 'pull' | 'retry', refetchRepos = false) => {
      if (!hostId || connState !== 'connected') {
        // Pull-to-refresh on a down host redials it now and restarts backoff; a dial in flight is left alone.
        if (connState === 'disconnected' || connState === 'reconnecting') {
          clientRef.current?.notifyForeground('app-resume')
        }
        return
      }
      if (intent === 'pull') {
        setRefreshing(true)
        setRefreshGeneration((count) => count + 1)
      }
      const match = { queryKey: hostWorktreeCatalogKey(hostId), exact: true } as const
      await queryClient.cancelQueries(match)
      if (clientRef.current !== client || client?.getState() !== 'connected') {
        if (intent === 'pull') {
          setRefreshing(false)
        }
        return
      }
      const clearIntent = client && hostWorktreeCatalogLoad(client, hostId).requestIntent(intent)
      try {
        const catalogRefresh = queryClient
          .refetchQueries({ ...match, type: 'active' })
          .finally(() => clearIntent?.())
        if (intent === 'pull') {
          await Promise.all([
            catalogRefresh,
            queryClient.refetchQueries({
              queryKey: hostScopeKey(hostId),
              type: 'active',
              predicate: (query) =>
                query.queryKey[2] !== hostWorktreeCatalogQuery.family && isHostListQuery(query)
            })
          ])
        } else if (refetchRepos) {
          await Promise.all([
            catalogRefresh,
            queryClient.refetchQueries({
              queryKey: hostRepoCatalogKey(hostId),
              exact: true,
              type: 'active'
            })
          ])
        } else {
          await catalogRefresh
        }
      } finally {
        if (intent === 'pull') {
          setRefreshing(false)
        }
      }
    },
    [client, connState, hostId, queryClient]
  )
  const onRefresh = useCallback(() => refresh('pull'), [refresh])
  const onRetry = useCallback((refetchRepos = false) => refresh('retry', refetchRepos), [refresh])
  const phase =
    catalog.isFetching && load.intent !== 'pull' && (!mountAdmitted || load.intent === 'retry')
      ? ('loading' as const)
      : ('idle' as const)

  return {
    fetchWorktrees,
    hosted: Platform.OS === 'web' || !!client?.getShellHostStatus,
    onRefresh,
    onRetry,
    phase,
    refreshGeneration,
    refreshing,
    // The other host-list reads follow the catalog's visibility.
    subscribed,
    readAt: state.worktreeDisplay.readAt ?? null
  }
}

export type HostWorktreeCatalog = ReturnType<typeof useHostWorktreeCatalog>
