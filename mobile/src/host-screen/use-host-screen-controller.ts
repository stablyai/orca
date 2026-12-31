import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useLocalSearchParams, useNavigation, usePathname } from 'expo-router'
import { useLeaveHostList, useRouteHandoff } from '../navigation/route-handoff'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useRedial } from '../components/host-connection/use-redial'
import { visibleHostRouteNotice } from '../host-route-notice'
import { useResponsiveLayout } from '../layout/responsive-layout'
import {
  useForgetHostClient,
  useForceReconnect,
  useHostClient
} from '../transport/connection/host-client-hooks'
import { useHostConnectionInputs } from '../transport/connection/client-context-connection-metrics'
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
import { summarizeActiveWorkspaceFilters } from '#shared/workspace-view/workspace-row-filters'
import { useHostWorktreeActions } from './workspace-actions/use-host-worktree-actions'
import type { OnRowPatched } from './workspace-actions/use-host-worktree-row-writes'
import { useHostWorktreeCatalog } from './catalog/use-host-worktree-catalog'
import { useRetryTooLargeServers } from './catalog/use-retry-too-large-servers'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { classifyConnection } from '../transport/connection/connection-health'
import { useHostBots } from '../bots/use-host-bots'
import { botServerHosts } from '../worktree/execution-hosts/server-workspaces'
import { useOrderHold, useStillWhileHeld } from '../home/tabs/use-list-order-hold'
import { useQueryClient } from '@tanstack/react-query'
import { refreshBotListing } from '../bots/host-bot-listing-query'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

const NO_ROWS: Worktree[] = []
const NO_CLIENT = { current: null }

export type HostScreenProps = {
  embedded?: boolean
  // Layout-mounted sidebars lack route params; receive them explicitly.
  hostId?: string
  // True while a mounted embedded sidebar is collapsed off-screen.
  hidden?: boolean
  onHideSidebar?: () => void
  /** The list is drawn elsewhere: nothing only a list needs is read, and this hears a delete take a row or
   *  give it back. Never changes. */
  onRowTaken?: (row: Worktree, taken: boolean | 'deleted') => void
  /** That list's rows hear this screen's pins, read marks and statuses, too. */
  onRowPatched?: OnRowPatched
}

export function useHostScreenController({
  embedded = false,
  hostId: hostIdProp,
  hidden = false,
  onHideSidebar,
  onRowTaken,
  onRowPatched
}: HostScreenProps = {}) {
  const t = useMobileTranslation()
  const params = useLocalSearchParams<{ hostId: string; notice?: string }>()
  const hostId = hostIdProp ?? params.hostId
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null)
  const navigation = useNavigation<{ setParams: (params: { notice: string }) => void }>()
  const noticeParam = params.notice?.trim()
  // This list stays mounted when a session returns to it, so a notice shown before must be able to show again.
  if (!noticeParam && dismissedNotice !== null) {
    setDismissedNotice(null)
  }
  const dismissRouteNotice = useCallback(
    (notice: string) => {
      setDismissedNotice(notice)
      navigation.setParams({ notice: '' })
    },
    [navigation]
  )
  const routeNotice = visibleHostRouteNotice(t, embedded, noticeParam, dismissedNotice)
  // Use route handoff so the shell opens routes absent from the page instead of pushing them into this document.
  const router = useRouteHandoff()
  const pathname = usePathname()
  const insets = useSafeAreaInsets()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { client, state: connState } = useHostClient(hostId)
  const connectionInputs = useHostConnectionInputs(hostId)
  const { lastConnectedAt } = connectionInputs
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
      ...connectionInputs,
      hostName: state.hostName,
      // Link-local hosts are never dialed directly, so a refusal there must advise re-pairing.
      endpoint: storedHost?.endpoint
    },
    t
  )
  const hostDisplay = useHostDisplay(
    hostId && state.hostName
      ? { id: hostId, name: state.hostName, ...state.hostStoredDescriptor }
      : null
  )

  useHostScreenIdentity({ client, hostId, state })
  const listElsewhere = onRowTaken !== undefined
  const listHidden = hidden || listElsewhere
  // What only a list reads and focuses.
  const list = listElsewhere
    ? {
        client: null,
        hostId: undefined,
        state: { ...state, worktrees: NO_ROWS, lastKnownWorktrees: NO_ROWS, clientRef: NO_CLIENT }
      }
    : { client, hostId, state }
  const sidebarFeed = useSwitchedHostSidebarFeed(client, hostId, !listHidden)
  const queryClient = useQueryClient()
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
    ...list,
    lastConnectedAt,
    connState,
    embedded: embedded || listElsewhere,
    hidden: listHidden,
    hostCapabilities,
    hostStatusReadable: statusReadable,
    hostStatusPending: statusPending,
    sidebarFeed: sidebarFeed?.triggers ?? null,
    syncViewSettingsFromDesktop: settings.syncViewSettingsFromDesktop
  })
  const { syncViewSettingsFromDesktop } = settings
  useEffect(() => {
    if (listElsewhere && !hidden) {
      // The menu's Status columns, which the list's own lifecycle reads otherwise.
      void syncViewSettingsFromDesktop()
    }
  }, [listElsewhere, hidden, syncViewSettingsFromDesktop])
  // Opening a desktop's screen reads its too-large servers once more.
  useRetryTooLargeServers(catalog.subscribed ? client : null, hostId, hostCapabilities)
  useHostRepoMetadata({
    client,
    hostId,
    state,
    subscribed: listElsewhere ? !hidden : catalog.subscribed,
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
    leaveHostList: useLeaveHostList(embedded),
    onRowPatched,
    onRowTaken,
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
    list.state,
    hostPlatform,
    t,
    catalog
  )
  const relayedBotHosts = botServerHosts(state.serverWorkspaces)
  const hostBots = useHostBots({
    client,
    pairedHostId: hostId,
    connState,
    hostCapabilities,
    hostLabel: state.hostName,
    serverHosts: relayedBotHosts,
    confirmedServerHosts: catalog.allRelayHostsSnapshot,
    refreshGeneration: catalog.refreshGeneration,
    paused: listHidden
  })
  const bots = hostBots.listings
  const botsLoading =
    !hidden &&
    connState === 'connected' &&
    !hostBots.botsOff &&
    !hostBots.openedKept &&
    (hostBots.pending ||
      catalog.relayDiscoveryPending ||
      (catalog.initialCatalogPending && !hostBots.localConfirmedEmpty))
  const botsDiscoveryFailed =
    !hidden && connState === 'connected' && !hostBots.botsOff && catalog.relayDiscoveryFailed
  const orderHold = useOrderHold(!listHidden)
  const live = useMemo(
    () => ({ hostId, feed, displayWorktrees, hostContextOf, bots }),
    [hostId, feed, displayWorktrees, hostContextOf, bots]
  )
  const held = useStillWhileHeld(live, orderHold.holding)
  // Another computer's rows never wait: a tap would open them on this one.
  const listed = held.hostId === hostId ? held : live
  const sectionsResult = useHostListSections({
    client,
    connected: connState === 'connected',
    ...listed,
    hostPlatform,
    hostInstallationId,
    hostCapabilities,
    state,
    botsLive: hostBots.listingsLive,
    botsLoading,
    botsDiscoveryFailed,
    capBots: !embedded && !isWideLayout,
    refreshGeneration: catalog.refreshGeneration,
    hidden: listHidden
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
  const { redialing, redial } = useRedial(() => void forceReconnectHost(hostId))

  return {
    actions,
    activeFilterCount,
    showClearProjectFilter,
    bots,
    botsLoading,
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
    floatingWorkspaceEnabled,
    hostCapabilities,
    hostDisplay,
    hostId,
    hidden,
    insets,
    isReadOnly: connState === 'auth-failed',
    isWideLayout,
    lastConnectedAt,
    listHoldProps: orderHold.scrollProps,
    noticeParam,
    onHideSidebar,
    redial,
    redialing,
    routeNotice,
    router,
    sectionsResult,
    dismissRouteNotice,
    settings,
    state,
    newBot: {
      hostId: newBotHostId,
      open: setNewBotHostId,
      // Its Home is a new row too; hosts that don't push rows would leave it to the backstop poll.
      created: (exec: ExecutionHostId) => {
        if (hostId) {
          refreshBotListing(queryClient, hostId, exec)
        }
        void catalog.fetchWorktrees()
      }
    }
  }
}

export type HostScreenController = ReturnType<typeof useHostScreenController>
