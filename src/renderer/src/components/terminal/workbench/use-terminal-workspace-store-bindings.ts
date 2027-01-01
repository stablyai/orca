import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActivityTerminalPortals } from '../../activity/terminal-portal/activity-terminal-portal'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import type { TerminalWorkspaceFoundation } from './use-terminal-workspace-foundation'
import { appStoreActions } from '@/store/actions'

export function useTerminalWorkspaceStoreBindings(controller: TerminalWorkspaceFoundation) {
  const { activeView, renderedActiveWorktreeId } = controller
  const activeTabId = useAppStoreKey('activeTabId')
  const activeTabIdByWorktree = useAppStoreKey('activeTabIdByWorktree')
  const createTab = appStoreActions.createTab
  const closeTab = appStoreActions.closeTab
  const setActiveTab = appStoreActions.setActiveTab
  const setActiveWorktree = appStoreActions.setActiveWorktree
  const setTabCustomTitle = appStoreActions.setTabCustomTitle
  const setTabColor = appStoreActions.setTabColor
  const consumeSuppressedPtyExit = appStoreActions.consumeSuppressedPtyExit
  const expandedPaneByTabId = useAppStoreKey('expandedPaneByTabId')
  const workspaceSessionReady = useAppStoreKey('workspaceSessionReady')
  const hydrationSucceeded = useAppStoreKey('hydrationSucceeded')
  const terminalStartupRestorationReady = useAppStoreKey('terminalStartupRestorationReady')
  const startupWorktreeRefreshCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  const openFiles = useAppStoreKey('openFiles')
  const activeFileId = useAppStoreKey('activeFileId')
  const activeBrowserTabId = useAppStoreKey('activeBrowserTabId')
  const activeTabType = useAppStoreKey('activeTabType')
  const keybindings = useAppStoreKey('keybindings')
  const terminalShortcutPolicy = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalShortcutPolicy ?? 'orca-first'
  )
  const terminalFirstShortcutExceptions = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalFirstShortcutExceptions
  )
  const mobileEmulatorEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.mobileEmulatorEnabled !== false
  )
  const setActiveTabType = appStoreActions.setActiveTabType
  const setActiveFile = appStoreActions.setActiveFile
  const closeFile = appStoreActions.closeFile
  const makePreviewFilePermanent = appStoreActions.makePreviewFilePermanent
  const pinFile = appStoreActions.pinFile
  const activeWorktreeBrowserTabs = useAppStoreKey(
    'browserTabsByWorktree',
    (browserTabsByWorktree) =>
      renderedActiveWorktreeId ? browserTabsByWorktree[renderedActiveWorktreeId] : undefined
  )
  const createBrowserTab = appStoreActions.createBrowserTab
  const openNewBrowserTabInActiveWorkspace = appStoreActions.openNewBrowserTabInActiveWorkspace
  const openNewMarkdownInActiveWorkspace = appStoreActions.openNewMarkdownInActiveWorkspace
  const openNewTerminalTabInActiveWorkspace = appStoreActions.openNewTerminalTabInActiveWorkspace
  const closeBrowserTab = appStoreActions.closeBrowserTab
  const setActiveBrowserTab = appStoreActions.setActiveBrowserTab
  const groupsByWorktree = useAppStoreKey('groupsByWorktree')
  const layoutByWorktree = useAppStoreKey('layoutByWorktree')
  const activeGroupIdByWorktree = useAppStoreKey('activeGroupIdByWorktree')
  const ensureWorktreeRootGroup = appStoreActions.ensureWorktreeRootGroup
  const reconcileWorktreeTabModel = appStoreActions.reconcileWorktreeTabModel
  const tabBarOrder = useAppStoreKey('tabBarOrderByWorktree', (tabBarOrderByWorktree) =>
    renderedActiveWorktreeId ? tabBarOrderByWorktree[renderedActiveWorktreeId] : undefined
  )
  const activityTerminalPortals: ActivityTerminalPortalTarget[] = useActivityTerminalPortals(
    activeView === 'activity'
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
    terminalFirstShortcutExceptions,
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
