import type { MobileSessionGroups } from './mobile-session-groups'
import { useCallback, useContext } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import { Bot } from 'lucide-react-native'
import { ITEM_ONLY_PARAM } from '../navigation/host-stack-navigation'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { noteUserOpen } from '../query/user-open-intent'
import { formatDiffCommentsForTyping } from '../source-control/review/review-notes/mobile-diff-comments'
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
import { MakeRoomContext } from '../layout/list-fold'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'

export function useMobileSessionPanelRouteActions(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'workspace'
    | 'screenLayout'
    | 'diffNotes'
    | 'creation'
    | 'sheets'
    | 'hostFeatures'
    | 'feedback'
    | 'diffNoteActions'
    | 'attachments'
    | 'terminalCreate'
  >
) {
  const t = useMobileTranslation()
  const hostUpdate = useHostUpdateToast()
  const executionHost = useWorkspaceExecutionHost()
  const { hostId, worktreeId, isFolderWorkspaceRoute, isFloatingWorkspaceRoute, router } =
    scope.route
  const { worktreeName, prRepoContextLoaded, prIsGithubRepo } = scope.workspace
  const { activePanel, setActivePanel, setSessionContentRowWidth, canDockPanel, canDockItems } =
    scope.screenLayout
  const { pendingDiffNotesDelivery, setPendingDiffNotesDelivery } = scope.diffNotes
  const { creating, creatingBrowser, creatingMarkdown, setCreateError } = scope.creation
  const { setShowCreateTabDrawer, setShowQuickCommands } = scope.sheets
  const { createTabAgentLoadState, createTabAgentOptions } = scope.attachments
  const { agentSessionHistorySupported, quickCommandsSupported } = scope.hostFeatures
  const { clearDeliveredDiffComments, sendDiffNotesToNewAgent } = scope.diffNoteActions
  const { handleCreateTerminal } = scope.terminalCreate
  const { showToast } = scope.feedback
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
  const diffNotesAgents = createTabAgentOptions.filter((option) => !option.custom)
  const sendDiffNotesStatusRow = mobileAgentLoadStatusRow({
    loadState: createTabAgentLoadState,
    optionCount: diffNotesAgents.length,
    errorHint: t('session.usePanelRouteActions.copyNotesHint', 'Copy notes instead'),
    t
  })
  const sendDiffNotesAgentActions: ActionSheetAction[] =
    pendingDiffNotesDelivery === null
      ? []
      : sendDiffNotesStatusRow
        ? [sendDiffNotesStatusRow]
        : diffNotesAgents.map((option) => ({
            id: `agent:${option.agent}`,
            label: option.label,
            hint: t('session.usePanelRouteActions.newSessionHint', 'New agent thread'),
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
                  typedPrompt: formatDiffCommentsForTyping(delivery.comments),
                  onPromptSent: () => void clearDeliveredDiffComments(delivery.comments)
                })
              })
            }
          }))

  const handleSessionContentRowLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    if (width <= 0) {
      return
    }
    setSessionContentRowWidth((prev) => (prev === width ? prev : width))
  }, [])

  // `params` say where a pushed panel opens; a docked one is told by its own state.
  const makeRoom = useContext(MakeRoomContext)
  const handlePanelTap = (tapped: Exclude<ActivePanel, null>, params?: Record<string, string>) => {
    const action = resolvePanelAction({
      canDock:
        (tapped === 'items' ? canDockItems : canDockPanel) && params?.[ITEM_ONLY_PARAM] !== '1',
      tapped,
      current: activePanel
    })
    const hub = (panel: ActivePanel) => panel === 'sourceControl' || panel === 'pr'
    if (action.kind === 'dock') {
      // Switching between Source Control and PR keeps the same hub, and its read, mounted.
      if (hub(action.next) && !hub(activePanel)) {
        noteUserOpen(gitStatusOpenKey(worktreeId))
      }
      setActivePanel(action.next)
      return
    }
    // On an opened iPhone Duo the list beside this folds away, and the panel docks in its room.
    if (makeRoom && !isFloatingWorkspaceRoute && tapped !== 'items' && !params) {
      if (hub(tapped)) {
        noteUserOpen(gitStatusOpenKey(worktreeId))
      }
      makeRoom()
      setActivePanel(tapped)
      return
    }
    const descriptor = panelRouteDescriptor(action.panel)
    router.push({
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
