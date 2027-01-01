import { useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams } from 'expo-router'
import { useRouteHandoff } from '../navigation/route-handoff'
import { ITEM_ONLY_PARAM } from '../navigation/host-stack-navigation'
import { HOST_DOCK_MIN_WIDTH } from '../storage/preferences'
import { useForceReconnect } from '../transport/connection/host-client-hooks'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { useLastConnectedAt } from '../transport/connection/client-context-connection-metrics'
import { useCalmConnectionState } from '../transport/connection/calm-connection-state'
import { useResponsiveLayout } from '../layout/responsive-layout'
import {
  type ActivePanel,
  ITEMS_DOCK_MIN_MAIN_WIDTH,
  ITEMS_DOCK_MIN_WIDTH,
  canDockSessionPanel
} from './session-panel-host'
import { useMobilePrBranchContext } from '../source-control/review/pull-request/use-mobile-pr-branch-context'
import { isFloatingWorkspaceWorktreeId } from './floating-workspace'
import { useLiveWorktreeName } from '../worktree/row-presentation/use-live-worktree-name'
import { useMobileSessionProjectName } from './use-mobile-session-project-name'
import { useMissingWorktreeBounce } from './use-missing-worktree-bounce'
import { hostRouteWithNotice } from '../host-route-notice'
import { wasBotHomeMoving } from '../bots/core/moving-bot-homes'
import {
  CREATED_HOST_WARNING_PARAM,
  CREATED_SETUP_UPDATE_PARAM,
  readCreatedWorkspaceWarning
} from '../host-new-worktree-session-route'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'

export function useMobileSessionFoundation() {
  const {
    hostId,
    worktreeId,
    name: routeWorktreeName,
    created,
    warning: createdWarning,
    [CREATED_SETUP_UPDATE_PARAM]: setupParam,
    [CREATED_HOST_WARNING_PARAM]: hostWarningParam,
    [ITEM_ONLY_PARAM]: itemOnlyParam
  } = useLocalSearchParams<{
    hostId: string
    worktreeId: string
    name?: string
    created?: string
    warning?: string
    [CREATED_SETUP_UPDATE_PARAM]?: string
    [CREATED_HOST_WARNING_PARAM]?: string
    [ITEM_ONLY_PARAM]?: string
  }>()
  const isFolderWorkspaceRoute = worktreeId.startsWith('folder:')
  const isFloatingWorkspaceRoute = isFloatingWorkspaceWorktreeId(worktreeId)
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const {
    client,
    clientId,
    state: connState,
    pairedHostClient,
    pairedHostState,
    workspaceServer
  } = useWorkspaceClient(hostId)
  const { hostCapabilities } = useHostProtocolGates()
  const lastConnectedAt = useLastConnectedAt(hostId)
  // What every part of the screen shows, so a brief self-healing drop flickers no label and dims no key.
  const presentedConnState = useCalmConnectionState(connState, lastConnectedAt, hostId)
  const forceReconnectHost = useForceReconnect()
  const {
    name: worktreeName,
    path: worktreePath,
    hostId: worktreeHostId,
    branch: worktreeBranch,
    resolution: worktreeResolution
  } = useLiveWorktreeName({
    client,
    connState,
    routeName: routeWorktreeName,
    worktreeId
  })
  const worktreeRepo = useMobileSessionProjectName({
    hostId,
    client,
    connState,
    worktreeId,
    executionHost: worktreeHostId
  })
  useMissingWorktreeBounce({
    hostId,
    worktreeId,
    resolution: worktreeResolution,
    bounce: (id) =>
      router.dismissTo(
        hostRouteWithNotice(id, wasBotHomeMoving(worktreeId) ? 'bot-moved' : 'worktree-missing')
      )
  })
  const { isWideLayout } = useResponsiveLayout()
  const [dockedPanel, setActivePanel] = useState<ActivePanel>(null)
  const [sessionContentRowWidth, setSessionContentRowWidth] = useState(0)
  const canDockPanel =
    !isFloatingWorkspaceRoute &&
    canDockSessionPanel({
      isWideLayout,
      availableWidth: sessionContentRowWidth,
      dockWidth: HOST_DOCK_MIN_WIDTH
    })
  // Too narrow to dock, a panel waits for its room to come back; the push layout never sees it.
  const activePanel = canDockPanel ? dockedPanel : null
  // Items needs the wider row only to open: closing an open dock would drop its unsaved edits.
  const canDockItems =
    canDockPanel &&
    (activePanel === 'items' ||
      canDockSessionPanel({
        isWideLayout,
        availableWidth: sessionContentRowWidth,
        dockWidth: ITEMS_DOCK_MIN_WIDTH,
        minMainWidth: ITEMS_DOCK_MIN_MAIN_WIDTH
      }))
  // Gate hosted reviews on repo provider without paying for unused branch identity reads.
  const { isSupportedRepo: prIsGithubRepo, repoLoaded: prRepoContextLoaded } =
    useMobilePrBranchContext({
      // Synthetic floating workspaces have no repo; a null client prevents the probe.
      client: isFloatingWorkspaceRoute ? null : client,
      connState,
      worktreeId,
      includeBranchIdentity: false
    })
  if (prRepoContextLoaded && !prIsGithubRepo && activePanel === 'pr') {
    setActivePanel(null)
  }
  const initialCreateWarning = readCreatedWorkspaceWarning({
    warning: typeof createdWarning === 'string' ? createdWarning : undefined,
    setup: typeof setupParam === 'string' ? setupParam : undefined,
    hostWarning: typeof hostWarningParam === 'string' ? hostWarningParam : undefined
  })
  return {
    route: {
      hostId,
      worktreeId,
      routeWorktreeName,
      created,
      createdWarning,
      isFolderWorkspaceRoute,
      isFloatingWorkspaceRoute,
      router,
      itemOnly: itemOnlyParam === '1',
      initialCreateWarning
    },
    connection: {
      client,
      clientId,
      connState,
      presentedConnState,
      pairedHostClient,
      pairedHostState,
      workspaceServer,
      hostCapabilities,
      lastConnectedAt,
      forceReconnectHost
    },
    workspace: {
      worktreeName,
      worktreePath,
      worktreeHostId,
      worktreeBranch,
      worktreeRepo,
      worktreeResolution,
      prIsGithubRepo,
      prRepoContextLoaded
    },
    screenLayout: {
      insets,
      isWideLayout,
      activePanel,
      dockedPanel,
      setActivePanel,
      sessionContentRowWidth,
      setSessionContentRowWidth,
      canDockPanel,
      canDockItems
    }
  }
}
