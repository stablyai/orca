import { useEffect, useMemo, useReducer, useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useLocalSearchParams, usePathname } from 'expo-router'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { visibleHostRouteNotice } from '../host-route-notice'
import { useActiveWorktreeScroll } from '../hooks/use-active-worktree-scroll'
import { useResponsiveLayout } from '../layout/responsive-layout'
import {
  useForgetHostClient,
  useForceReconnect,
  useHostClient
} from '../transport/connection/host-client-hooks'
import {
  useLastConnectedAt,
  useReconnectAttempt,
  useRelayRecoveryStatus
} from '../transport/connection/client-context-connection-metrics'
import {
  useHostDisplayWorktrees,
  useResolvedHostPlatform
} from './workspace-list/use-host-display-worktrees'
import { useHostListSections } from './workspace-list/use-host-list-sections'
import { useSwitchedHostSidebarFeed } from './sidebar-feed/use-host-sidebar-feed'
import { useHostProjectSections } from './catalog/use-host-project-sections'
import { useHostRepoMetadata } from './catalog/use-host-repo-metadata'
import { peekStoredHost, useHostScreenIdentity } from './identity/use-host-screen-identity'
import { useHostScreenState } from './use-host-screen-state'
import { useHostViewSettings } from './view-settings/use-host-view-settings'
import { summarizeActiveWorkspaceFilters } from '../../../src/shared/workspace-view/workspace-row-filters'
import { useHostWorktreeActions } from './workspace-actions/use-host-worktree-actions'
import { useHostWorktreeCatalog } from './catalog/use-host-worktree-catalog'
import { useRetryTooLargeServers } from './catalog/use-retry-too-large-servers'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { classifyConnection } from '../transport/connection/connection-health'
import { useHostBots } from '../bots/use-host-bots'
import type { BotsChangeScope } from '../worktree/execution-hosts/host-worktree-refresh'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'

export type HostScreenProps = {
  embedded?: boolean
  // Layout-mounted sidebars lack route params; receive them explicitly.
  hostId?: string
  // True while a mounted embedded sidebar is collapsed off-screen.
  hidden?: boolean
  onHideSidebar?: () => void
}

export function useHostScreenController({
  embedded = false,
  hostId: hostIdProp,
  hidden = false,
  onHideSidebar
}: HostScreenProps = {}) {
  const t = useMobileTranslation()
  const params = useLocalSearchParams<{ hostId: string; notice?: string }>()
  const hostId = hostIdProp ?? params.hostId
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null)
  const noticeParam = params.notice?.trim()
  const routeNotice = visibleHostRouteNotice(t, embedded, noticeParam, dismissedNotice)
  // Use route handoff so the shell opens routes absent from the page instead of pushing them into this document.
  const router = useRouteHandoff()
  const pathname = usePathname()
  const insets = useSafeAreaInsets()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { client, state: connState } = useHostClient(hostId)
  const reconnectAttempts = useReconnectAttempt(hostId)
  const lastConnectedAt = useLastConnectedAt(hostId)
  const relayRecovery = useRelayRecoveryStatus(hostId)
  const forgetHostClient = useForgetHostClient()
  const forceReconnectHost = useForceReconnect()
  const {
    hostCapabilities,
    statusPending,
    statusReadable,
    floatingWorkspaceEnabled,
    hostInstallationId
  } = useHostProtocolGates()
  const storedHost = peekStoredHost(hostId)
  const state = useHostScreenState(hostId, storedHost)
  const settings = useHostViewSettings({ client, connState, state })
  const connectionVerdict = classifyConnection(
    {
      state: connState,
      reconnectAttempts,
      lastConnectedAt,
      hostName: state.hostName,
      // Link-local hosts are never dialed directly, so a refusal there must advise re-pairing.
      endpoint: storedHost?.endpoint,
      ...relayRecovery
    },
    t
  )
  const hostDisplay = useHostDisplay(
    hostId && state.hostName
      ? { id: hostId, name: state.hostName, ...state.hostStoredDescriptor }
      : null
  )

  useHostScreenIdentity({ client, hostId, state })
  const sidebarFeed = useSwitchedHostSidebarFeed(client, hostId, !hidden)
  // The host's botsChanged re-reads its own bots; a reconnect or the foreground, every host's.
  const [botsChangeKeys, noteBotsChanged] = useReducer(
    (keys: Record<BotsChangeScope, number>, scope: BotsChangeScope) => ({
      ...keys,
      [scope]: keys[scope] + 1
    }),
    { host: 0, 'host-threads': 0, 'host-own-work': 0, 'every-host': 0 }
  )
  // The computer New bot starts on, while it is open.
  const [newBotHostId, setNewBotHostId] = useState<ExecutionHostId | null>(null)
  // Close sidebar-owned sheets if the sidebar collapses (e.g. flattening out of book posture).
  if (hidden) {
    if (state.showWorkspaceOptions) {
      state.setShowWorkspaceOptions(false)
    }
    if (state.actionTarget !== null) {
      state.setActionTarget(null)
    }
    if (state.confirmDelete !== null) {
      state.setConfirmDelete(null)
    }
    if (state.confirmRemoveHost) {
      state.setConfirmRemoveHost(false)
    }
    if (state.showNewWorktree) {
      state.setNewWorktreeVisible(false)
    }
    if (newBotHostId !== null) {
      setNewBotHostId(null)
    }
  }
  const catalog = useHostWorktreeCatalog({
    client,
    connState,
    embedded,
    hidden,
    hostCapabilities,
    hostStatusReadable: statusReadable,
    hostStatusPending: statusPending,
    hostId,
    sidebarFeed: sidebarFeed?.triggers ?? null,
    state,
    syncViewSettingsFromDesktop: settings.syncViewSettingsFromDesktop,
    onBotsChanged: noteBotsChanged
  })
  // Opening a desktop's screen reads its too-large servers once more.
  useRetryTooLargeServers(catalog.subscribed ? client : null, hostId, hostCapabilities)
  useHostRepoMetadata({
    client,
    hostId,
    state,
    subscribed: catalog.subscribed,
    refreshGeneration: catalog.refreshGeneration
  })
  const feed = sidebarFeed?.feed ?? null
  useHostProjectSections({
    client,
    hostId,
    state,
    subscribed: catalog.subscribed,
    feedCarriesCatalog: feed?.kind === 'ready' && feed.domains.projectCatalog !== null
  })
  const actions = useHostWorktreeActions({
    client,
    connState,
    embedded,
    fetchWorktrees: catalog.fetchWorktrees,
    forgetHostClient,
    hostCapabilities,
    hostId,
    pathname,
    router,
    state
  })
  const { navigationSeqRef } = actions
  useEffect(() => {
    navigationSeqRef.current += 1
  }, [navigationSeqRef, pathname])

  const hostPlatform = useResolvedHostPlatform(state, hostId)
  const { worktrees: displayWorktrees, hostContextOf } = useHostDisplayWorktrees(
    connState,
    state,
    hostPlatform
  )
  // Row identities, so a workspace swapped for another of the same count still rereads the bots.
  const botRowsKey = useMemo(
    () => displayWorktrees.map((row) => `${row.hostId ?? ''}|${row.worktreeId}`).join('\n'),
    [displayWorktrees]
  )
  const hostBots = useHostBots({
    client,
    pairedHostId: hostId,
    connState,
    hostCapabilities,
    hostLabel: state.hostName,
    serverHosts: state.serverWorkspaces.hosts,
    confirmedServerHosts: catalog.relayHostsSnapshot,
    rowsKey: botRowsKey,
    changeKey: botsChangeKeys['every-host'],
    pairedChangeKey:
      botsChangeKeys.host + botsChangeKeys['host-threads'] + botsChangeKeys['host-own-work'],
    pairedThreadsKey: botsChangeKeys['host-threads'],
    pairedOwnWorkKey: botsChangeKeys['host-threads'] + botsChangeKeys['host-own-work'],
    refreshGeneration: catalog.refreshGeneration,
    paused: hidden
  })
  const bots = hostBots.listings
  const botsLoading =
    !hidden &&
    connState === 'connected' &&
    !hostBots.botsOff &&
    (hostBots.pending ||
      catalog.relayDiscoveryPending ||
      (catalog.initialCatalogPending && !hostBots.localConfirmedEmpty))
  const botsDiscoveryFailed =
    !hidden && connState === 'connected' && !hostBots.botsOff && catalog.relayDiscoveryFailed
  const sectionsResult = useHostListSections({
    client,
    connected: connState === 'connected',
    hostId,
    feed,
    displayWorktrees,
    hostContextOf,
    hostPlatform,
    hostInstallationId,
    hostCapabilities,
    state,
    bots,
    botsLoading,
    botsDiscoveryFailed,
    capBots: !embedded && !isWideLayout,
    refreshGeneration: catalog.refreshGeneration,
    hidden
  })
  const { collapsedGroups, projectOrderBy } = sectionsResult
  const { uniqueRepos, hiddenProjects } = sectionsResult
  const { activeFilterCount, showClearProjectFilter } = useMemo(
    () =>
      summarizeActiveWorkspaceFilters(
        state.view.filters,
        uniqueRepos.map((repo) => repo.id),
        hiddenProjects.isProjectHidden
      ),
    [state.view.filters, uniqueRepos, hiddenProjects]
  )
  const existingWorktreePaths = useMemo(() => state.worktrees.map((w) => w.path), [state.worktrees])
  const activeWorktreeScroll = useActiveWorktreeScroll(
    sectionsResult.sections,
    collapsedGroups,
    !hidden
  )
  // Rebuilds the connection where this document owns it; a page in the app shell can only nudge it.
  const reconnect =
    hostId && forceReconnectHost
      ? () => void forceReconnectHost(hostId)
      : client
        ? () => client.notifyForeground('app-resume')
        : null

  return {
    actions,
    activeFilterCount,
    showClearProjectFilter,
    activeWorktreeScroll,
    bots,
    catalog,
    collapsedGroups,
    feed,
    projectOrderBy,
    client,
    connectionVerdict,
    connState,
    contentMaxWidth,
    displayWorktrees,
    embedded,
    existingWorktreePaths,
    floatingWorkspaceEnabled,
    forceReconnectHost,
    hostCapabilities,
    hostDisplay,
    hostId,
    hidden,
    insets,
    isReadOnly: connState === 'auth-failed',
    isWideLayout,
    lastConnectedAt,
    noticeParam,
    onHideSidebar,
    reconnect,
    reconnectAttempts,
    relayRecovery,
    routeNotice,
    router,
    sectionsResult,
    setDismissedNotice,
    settings,
    state,
    newBot: {
      hostId: newBotHostId,
      open: setNewBotHostId,
      // Its Home is a new row too; hosts that don't push rows would leave it to the backstop poll.
      created: () => {
        noteBotsChanged('every-host')
        void catalog.fetchWorktrees()
      }
    }
  }
}

export type HostScreenController = ReturnType<typeof useHostScreenController>
