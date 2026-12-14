import { useAppStore } from '../../../store/index'
import { useActivityTerminalPortals } from '../../activity/terminal-portal/activity-terminal-portal'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import type { TerminalWorkspaceFoundation } from './use-terminal-workspace-foundation'
import { appStoreActions } from '@/store/actions'

export function useTerminalWorkspaceStoreBindings(controller: TerminalWorkspaceFoundation) {
  const { activeView, renderedActiveWorktreeId } = controller
  const activeTabId = useAppStore((state) => state.activeTabId)
  const activeTabIdByWorktree = useAppStore((state) => state.activeTabIdByWorktree)
  const createTab = appStoreActions.createTab
  const closeTab = appStoreActions.closeTab
  const setActiveTab = appStoreActions.setActiveTab
  const setActiveWorktree = appStoreActions.setActiveWorktree
  const setTabCustomTitle = appStoreActions.setTabCustomTitle
  const setTabColor = appStoreActions.setTabColor
  const consumeSuppressedPtyExit = appStoreActions.consumeSuppressedPtyExit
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
  const setActiveTabType = appStoreActions.setActiveTabType
  const setActiveFile = appStoreActions.setActiveFile
  const closeFile = appStoreActions.closeFile
  const makePreviewFilePermanent = appStoreActions.makePreviewFilePermanent
  const pinFile = appStoreActions.pinFile
  const activeWorktreeBrowserTabs = useAppStore((state) =>
    renderedActiveWorktreeId ? state.browserTabsByWorktree[renderedActiveWorktreeId] : undefined
  )
  const createBrowserTab = appStoreActions.createBrowserTab
  const openNewBrowserTabInActiveWorkspace = appStoreActions.openNewBrowserTabInActiveWorkspace
  const openNewMarkdownInActiveWorkspace = appStoreActions.openNewMarkdownInActiveWorkspace
  const openNewTerminalTabInActiveWorkspace = appStoreActions.openNewTerminalTabInActiveWorkspace
  const closeBrowserTab = appStoreActions.closeBrowserTab
  const setActiveBrowserTab = appStoreActions.setActiveBrowserTab
  const groupsByWorktree = useAppStore((state) => state.groupsByWorktree)
  const layoutByWorktree = useAppStore((state) => state.layoutByWorktree)
  const activeGroupIdByWorktree = useAppStore((state) => state.activeGroupIdByWorktree)
  const ensureWorktreeRootGroup = appStoreActions.ensureWorktreeRootGroup
  const reconcileWorktreeTabModel = appStoreActions.reconcileWorktreeTabModel
  const tabBarOrder = useAppStore((state) =>
    renderedActiveWorktreeId ? state.tabBarOrderByWorktree[renderedActiveWorktreeId] : undefined
  )
  const crossWorkspacePaneOpen = useAppStore((state) => state.crossWorkspacePane !== null)
  const activityTerminalPortals: ActivityTerminalPortalTarget[] = useActivityTerminalPortals(
    activeView === 'activity' || crossWorkspacePaneOpen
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
    activeWorktreeBrowserTabs,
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
    tabBarOrder,
    activityTerminalPortals
  }
}

export type TerminalWorkspaceStoreController = TerminalWorkspaceFoundation &
  ReturnType<typeof useTerminalWorkspaceStoreBindings>
