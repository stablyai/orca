import { useCallback } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import { Bot } from 'lucide-react-native'
import { ITEM_ONLY_PARAM } from '../navigation/host-stack-navigation'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { noteUserOpen } from '../query/user-open-intent'
import { gitStatusOpenKey } from '../source-control/changes/mobile-git-status-query'
import {
  type ActivePanel,
  resolvePanelAction,
  shouldShowSessionHeaderChecksAction,
  panelRouteDescriptor
} from './session-panel-host'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { mobileAgentLoadStatusRow } from './agent-launch/mobile-agent-load-status-row'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  useWorkspaceExecutionHost,
  workspaceRouteHref,
  workspaceRouteParams
} from '../navigation/workspace-execution-host'
import type { MobileSessionPresentationModel } from './use-mobile-session-presentation'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'

type MobileSessionPanelRouteActionsScope = Pick<
  MobileSessionPresentationModel,
  | 'hostId'
  | 'worktreeId'
  | 'isFolderWorkspaceRoute'
  | 'isFloatingWorkspaceRoute'
  | 'router'
  | 'worktreeName'
  | 'activePanel'
  | 'setActivePanel'
  | 'setSessionContentRowWidth'
  | 'canDockPanel'
  | 'prRepoContextLoaded'
  | 'prIsGithubRepo'
  | 'pendingDiffNotesDelivery'
  | 'setPendingDiffNotesDelivery'
  | 'creating'
  | 'creatingBrowser'
  | 'creatingMarkdown'
  | 'setShowCreateTabDrawer'
  | 'createTabAgentLoadState'
  | 'createTabAgentOptions'
  | 'agentSessionHistorySupported'
  | 'clearDeliveredDiffComments'
  | 'sendDiffNotesToNewAgent'
  | 'handleCreateTerminal'
  | 'setCreateError'
  | 'setShowQuickCommands'
  | 'quickCommandsSupported'
  | 'showToast'
>

export function useMobileSessionPanelRouteActions(scope: MobileSessionPanelRouteActionsScope) {
  const t = useMobileTranslation()
  const hostUpdate = useHostUpdateToast()
  const executionHost = useWorkspaceExecutionHost()
  const {
    hostId,
    worktreeId,
    isFolderWorkspaceRoute,
    isFloatingWorkspaceRoute,
    router,
    worktreeName,
    activePanel,
    setActivePanel,
    setSessionContentRowWidth,
    canDockPanel,
    prRepoContextLoaded,
    prIsGithubRepo,
    pendingDiffNotesDelivery,
    setPendingDiffNotesDelivery,
    creating,
    creatingBrowser,
    creatingMarkdown,
    setShowCreateTabDrawer,
    createTabAgentLoadState,
    createTabAgentOptions,
    agentSessionHistorySupported,
    clearDeliveredDiffComments,
    sendDiffNotesToNewAgent,
    handleCreateTerminal,
    setCreateError,
    setShowQuickCommands,
    quickCommandsSupported,
    showToast
  } = scope
  const agentStatusRow = (errorHint: string): ActionSheetAction | null =>
    mobileAgentLoadStatusRow({
      loadState: createTabAgentLoadState,
      optionCount: createTabAgentOptions.length,
      errorHint,
      t
    })
  const createTabAgentStatusRow = agentStatusRow(
    t('session.usePanelRouteActions.checkHostHint', 'Check the host connection')
  )
  const sendDiffNotesStatusRow = agentStatusRow(
    t('session.usePanelRouteActions.copyNotesHint', 'Copy notes instead')
  )
  const sendDiffNotesAgentActions: ActionSheetAction[] =
    pendingDiffNotesDelivery === null
      ? []
      : sendDiffNotesStatusRow
        ? [sendDiffNotesStatusRow]
        : createTabAgentOptions.map((option) => ({
            id: `agent:${option.agent}`,
            label: option.label,
            hint: t('session.usePanelRouteActions.newSessionHint', 'New agent session'),
            icon: Bot,
            onPress: () => {
              const delivery = pendingDiffNotesDelivery
              setPendingDiffNotesDelivery(null)
              if (!delivery) {
                return
              }
              void sendDiffNotesToNewAgent(delivery, async () => {
                await handleCreateTerminal(option.agent, {
                  chatOnly: option.chatOnly,
                  initialPrompt: delivery.prompt,
                  onPromptSent: () => void clearDeliveredDiffComments(delivery.comments)
                })
              })
            }
          }))

  const handleSessionContentRowLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    setSessionContentRowWidth((prev) => (prev === width ? prev : width))
  }, [])

  // `params` say where a pushed panel opens; a docked one is told by its own state.
  const handlePanelTap = (tapped: Exclude<ActivePanel, null>, params?: Record<string, string>) => {
    const action = resolvePanelAction({
      canDock: canDockPanel && params?.[ITEM_ONLY_PARAM] !== '1',
      tapped,
      current: activePanel
    })
    if (action.kind === 'dock') {
      const hub = (panel: ActivePanel) => panel === 'sourceControl' || panel === 'pr'
      // Switching between Source Control and PR keeps the same hub, and its read, mounted.
      if (hub(action.next) && !hub(activePanel)) {
        noteUserOpen(gitStatusOpenKey(worktreeId))
      }
      setActivePanel(action.next)
      return
    }
    const descriptor = panelRouteDescriptor(action.panel)
    return router.push({
      pathname: descriptor.pathname,
      params: {
        hostId,
        worktreeId,
        name: worktreeName || '',
        ...descriptor.params,
        ...params,
        ...workspaceRouteParams(executionHost),
        [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: '1'
      }
    })
  }

  const openAgentSessionHistory = () => {
    const params = new URLSearchParams({ name: worktreeName || '', origin: 'session' })
    router.push(
      workspaceRouteHref(
        `/h/${hostId}/agent-history/${encodeURIComponent(worktreeId)}?${params.toString()}`,
        executionHost
      )
    )
  }
  const showAgentSessionHistoryAction =
    !isFolderWorkspaceRoute && !isFloatingWorkspaceRoute && agentSessionHistorySupported === true
  const showChecksAction = shouldShowSessionHeaderChecksAction({
    isFolderWorkspaceRoute: isFolderWorkspaceRoute || isFloatingWorkspaceRoute,
    repoContextLoaded: prRepoContextLoaded,
    hostedChecksSupported: prIsGithubRepo
  })
  const createTabBusy = creating || creatingBrowser || creatingMarkdown
  const handleOpenNewTab = () => {
    setCreateError('')
    setShowCreateTabDrawer(true)
  }
  const handleOpenQuickCommands = () => {
    if (quickCommandsSupported === true) {
      setShowQuickCommands(true)
      return
    }
    showToast(
      quickCommandsSupported === false
        ? hostUpdate
        : t(
            'session.tabStrip.checkingCapabilities',
            'Checking desktop capabilities — try again in a moment'
          ),
      1600
    )
  }
  return {
    createTabAgentStatusRow,
    sendDiffNotesAgentActions,
    handleSessionContentRowLayout,
    handlePanelTap,
    openAgentSessionHistory,
    showAgentSessionHistoryAction,
    showChecksAction,
    createTabBusy,
    handleOpenNewTab,
    handleOpenQuickCommands
  }
}

export type MobileSessionPanelRouteActionsModel = MobileSessionPresentationModel &
  ReturnType<typeof useMobileSessionPanelRouteActions>
