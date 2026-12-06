import { useAppStore } from '../../../store/index'
import { useActivityTerminalPortals } from '../../activity/terminal-portal/activity-terminal-portal'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import type { TerminalWorkspaceFoundation } from './use-terminal-workspace-foundation'
import { useMemo } from 'react'
import { useChatSplitTerminalTargets } from '@/components/cross-project-chat-split/chat-split-terminal-anchors'

export function useTerminalWorkspaceStoreBindings(controller: TerminalWorkspaceFoundation) {
  const { activeView, renderedActiveWorktreeId } = controller
  const activeTabId = useAppStore((state) => state.activeTabId)
  const activeTabIdByWorktree = useAppStore((state) => state.activeTabIdByWorktree)
  const createTab = useAppStore((state) => state.createTab)
  const closeTab = useAppStore((state) => state.closeTab)
  const setActiveTab = useAppStore((state) => state.setActiveTab)
  const setActiveWorktree = useAppStore((state) => state.setActiveWorktree)
  const setTabCustomTitle = useAppStore((state) => state.setTabCustomTitle)
  const setTabColor = useAppStore((state) => state.setTabColor)
  const consumeSuppressedPtyExit = useAppStore((state) => state.consumeSuppressedPtyExit)
  const expandedPaneByTabId = useAppStore((state) => state.expandedPaneByTabId)
  const workspaceSessionReady = useAppStore((state) => state.workspaceSessionReady)
  const hydrationSucceeded = useAppStore((state) => state.hydrationSucceeded)
  const terminalStartupRestorationReady = useAppStore(
    (state) => state.terminalStartupRestorationReady
  )
  const startupWorktreeRefreshCompleted = useAppStore(
    (state) => state.startupWorktreeRefreshCompleted
  )
  const openFiles = useAppStore((state) => state.openFiles)
  const activeFileId = useAppStore((state) => state.activeFileId)
  const activeBrowserTabId = useAppStore((state) => state.activeBrowserTabId)
  const activeTabType = useAppStore((state) => state.activeTabType)
  const keybindings = useAppStore((state) => state.keybindings)
  const terminalShortcutPolicy = useAppStore(
    (state) => state.settings?.terminalShortcutPolicy ?? 'orca-first'
  )
  const mobileEmulatorEnabled = useAppStore(
    (state) => state.settings?.mobileEmulatorEnabled !== false
  )
  const setActiveTabType = useAppStore((state) => state.setActiveTabType)
  const setActiveFile = useAppStore((state) => state.setActiveFile)
  const closeFile = useAppStore((state) => state.closeFile)
  const makePreviewFilePermanent = useAppStore((state) => state.makePreviewFilePermanent)
  const pinFile = useAppStore((state) => state.pinFile)
  const browserTabsByWorktree = useAppStore((state) => state.browserTabsByWorktree)
  const createBrowserTab = useAppStore((state) => state.createBrowserTab)
  const openNewBrowserTabInActiveWorkspace = useAppStore(
    (state) => state.openNewBrowserTabInActiveWorkspace
  )
  const openNewMarkdownInActiveWorkspace = useAppStore(
    (state) => state.openNewMarkdownInActiveWorkspace
  )
  const openNewTerminalTabInActiveWorkspace = useAppStore(
    (state) => state.openNewTerminalTabInActiveWorkspace
  )
  const closeBrowserTab = useAppStore((state) => state.closeBrowserTab)
  const setActiveBrowserTab = useAppStore((state) => state.setActiveBrowserTab)
  const groupsByWorktree = useAppStore((state) => state.groupsByWorktree)
  const layoutByWorktree = useAppStore((state) => state.layoutByWorktree)
  const activeGroupIdByWorktree = useAppStore((state) => state.activeGroupIdByWorktree)
  const ensureWorktreeRootGroup = useAppStore((state) => state.ensureWorktreeRootGroup)
  const reconcileWorktreeTabModel = useAppStore((state) => state.reconcileWorktreeTabModel)
  const tabBarOrderByWorktree = useAppStore((state) => state.tabBarOrderByWorktree)
  const tabBarOrder = renderedActiveWorktreeId
    ? tabBarOrderByWorktree[renderedActiveWorktreeId]
    : undefined
  const activityTargets = useActivityTerminalPortals(activeView === 'activity')
  const workbenchTargets = useChatSplitTerminalTargets(
    activeView === 'terminal' &&
      workspaceSessionReady &&
      hydrationSucceeded &&
      terminalStartupRestorationReady
  )
  const activityTerminalPortals: ActivityTerminalPortalTarget[] = useMemo(
    () =>
      workbenchTargets.length > 0 ? [...activityTargets, ...workbenchTargets] : activityTargets,
    [activityTargets, workbenchTargets]
  )

  return {
    activeTabId,
    activeTabIdByWorktree,
    createTab,
    closeTab,
    setActiveTab,
    setActiveWorktree,
    setTabCustomTitle,
    setTabColor,
    consumeSuppressedPtyExit,
    expandedPaneByTabId,
    workspaceSessionReady,
    hydrationSucceeded,
    terminalStartupRestorationReady,
    startupWorktreeRefreshCompleted,
    openFiles,
    activeFileId,
    activeBrowserTabId,
    activeTabType,
    keybindings,
    terminalShortcutPolicy,
    mobileEmulatorEnabled,
    setActiveTabType,
    setActiveFile,
    closeFile,
    makePreviewFilePermanent,
    pinFile,
    browserTabsByWorktree,
    createBrowserTab,
    openNewBrowserTabInActiveWorkspace,
    openNewMarkdownInActiveWorkspace,
    openNewTerminalTabInActiveWorkspace,
    closeBrowserTab,
    setActiveBrowserTab,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    ensureWorktreeRootGroup,
    reconcileWorktreeTabModel,
    tabBarOrderByWorktree,
    tabBarOrder,
    activityTerminalPortals
  }
}

export type TerminalWorkspaceStoreController = TerminalWorkspaceFoundation &
  ReturnType<typeof useTerminalWorkspaceStoreBindings>
