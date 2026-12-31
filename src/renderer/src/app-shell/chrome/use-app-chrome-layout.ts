import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getExplorerTreeView } from '@/store/slices/right-sidebar/right-sidebar-route'
import { useShallow } from '@/store/shallow'
import { SYNC_FIT_PANES_EVENT } from '@/constants/terminal'
import { canShowRightSidebarForView } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { useViewOnlyBotPage } from '@/lib/view-only-bot-page'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { resolveLeftTitlebarChromeLayout } from '@/app-shell/chrome/titlebar-left-chrome'
import {
  hasVisiblePendingCreation,
  selectWorktreeCreationSurfaceShown
} from '@/lib/workspace/creation/worktree-creation-surface'
import {
  isBotWindow,
  isSecondarySidebarWindow,
  isSingleWorkspaceWindow,
  useWindowSupportsStatusBar
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '../../store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { selectActiveTerminalChromeState } from './active-terminal-chrome-selector'
import {
  selectAppRailVisible,
  selectAppRailWidth,
  selectRailPageHidesWorkspaceList,
  showsWorkspaceSidebarForView
} from '../../components/app-rail/app-rail-layout'
import {
  hasRequestedBackgroundTerminalWorktreeMount,
  subscribeBackgroundTerminalWorktreeMountRequests
} from '@/store/terminals/mounting/background-terminal-worktree-mount'

export type AppChromeLayout = ReturnType<typeof useAppChromeLayout>

/** Derive titlebar, tab-strip ownership and surface mount decisions from store state. */
export function useAppChromeLayout() {
  const workspaceWindowMode = isSingleWorkspaceWindow()
  const botWindowMode = isBotWindow()
  const secondarySidebarMode = isSecondarySidebarWindow()
  const supportsStatusBar = useWindowSupportsStatusBar()
  const activeView = useAppStoreKey('activeView')
  const savedSidebarOpen = useAppStoreKey('sidebarOpen')
  const sidebarWidth = useAppStoreKey('sidebarWidth')
  // With the rail on, a rail page fills the width: the list collapses for layout only and the saved state is kept.
  const listHiddenByRailPage = useAppStore(selectRailPageHidesWorkspaceList)
  const sidebarOpen = savedSidebarOpen && !listHiddenByRailPage
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarTab = useAppStoreKey('rightSidebarTab')
  const rightSidebarExplorerView = useAppStore(getExplorerTreeView)
  const isFullScreen = useAppStoreKey('isFullScreen')
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const {
    showTitlebarAppNameSetting,
    leftSidebarAppearanceMode,
    leftSidebarTintColor,
    leftSidebarTintOpacity
  } = useAppStoreFields(
    ['settings'],
    useShallow((s) => ({
      showTitlebarAppNameSetting: s.settings?.showTitlebarAppName,
      leftSidebarAppearanceMode: s.settings?.leftSidebarAppearanceMode,
      leftSidebarTintColor: s.settings?.leftSidebarTintColor,
      leftSidebarTintOpacity: s.settings?.leftSidebarTintOpacity
    }))
  )
  const appRailVisible = useAppStore(selectAppRailVisible) && !workspaceWindowMode
  // Zero while the rail auto-hides: it floats over the content instead of taking a column.
  const rawAppRailWidth = useAppStore(selectAppRailWidth)
  const appRailWidth = workspaceWindowMode ? 0 : rawAppRailWidth
  const activePendingCreationId = useAppStoreKey('activePendingCreationId')
  const startupSessionHydrated = useAppStoreKey('startupSessionHydrated')
  // Booleans only: App owns this hook, and raw active ids would re-render the whole app on every workspace switch.
  const { hasActiveWorktree, hasTabBar, activeTabCanExpand, effectiveActiveTabExpanded } =
    useAppStore(
      useShallow((s) => {
        const chrome = selectActiveTerminalChromeState(s)
        return {
          hasActiveWorktree: chrome.activeWorktreeId !== null,
          hasTabBar: chrome.tabCount >= 2,
          activeTabCanExpand: chrome.activeTabCanExpand,
          effectiveActiveTabExpanded: chrome.effectiveActiveTabExpanded
        }
      })
    )
  const backgroundTerminalMountRequested = useSyncExternalStore(
    subscribeBackgroundTerminalWorktreeMountRequests,
    hasRequestedBackgroundTerminalWorktreeMount,
    hasRequestedBackgroundTerminalWorktreeMount
  )

  const leftSidebarStyle = useMemo(
    () =>
      resolveLeftSidebarStyleVariables(
        leftSidebarAppearanceMode
          ? {
              leftSidebarAppearanceMode,
              leftSidebarTintColor,
              leftSidebarTintOpacity
            }
          : null
      ),
    [leftSidebarAppearanceMode, leftSidebarTintColor, leftSidebarTintOpacity]
  )

  // Floating tabs need workbench unsaved-close/quit protection even without an active workspace.
  const floatingWorkspaceHasTabs = useAppStoreKey(
    'unifiedTabsByWorktree',
    (unifiedTabsByWorktree) =>
      (unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.length ?? 0) > 0
  )
  const canMountTerminalWorkbenchNow =
    hasActiveWorktree || backgroundTerminalMountRequested || floatingWorkspaceHasTabs
  // Use state so discarded renders cannot leak the mount latch; the OR below covers this render.
  const [hasMountedTerminalWorkbench, setHasMountedTerminalWorkbench] = useState(false)
  if (canMountTerminalWorkbenchNow && !hasMountedTerminalWorkbench) {
    setHasMountedTerminalWorkbench(true)
  }
  // Lazy-mount for tabs, then retain hidden panes through temporary null selection during sleep/shutdown.
  const shouldMountTerminalWorkbench = canMountTerminalWorkbenchNow || hasMountedTerminalWorkbench
  // Creation owns faux chrome throughout; retain the previous workspace without its real chrome.
  const creationSurfaceShown = useAppStore(selectWorktreeCreationSurfaceShown)
  // A view-only bot's page has a full page's chrome, as Tasks does, whatever it was opened over.
  const viewOnlyPageOpen = useViewOnlyBotPage() !== null
  const creationLayoutActive = creationSurfaceShown && !viewOnlyPageOpen
  const creationPending = useAppStoreFields(
    ['activeView', 'activePendingCreationId', 'pendingWorktreeCreations'],
    hasVisiblePendingCreation
  )
  const workspaceChromeActive =
    activeView === 'terminal' && hasActiveWorktree && !creationSurfaceShown && !viewOnlyPageOpen
  // Activity/Space own full pages and hide the workspace sidebar; popped-out windows show a scoped sidebar.
  const showSidebar = showsWorkspaceSidebarForView(activeView)
  // Tasks/Landing keep sidebar-width chrome when open; creation suppresses stacked chrome.
  const stackedSidebarOpen =
    !workspaceChromeActive && !creationLayoutActive && showSidebar && sidebarOpen
  // Creation retains sidebar chrome; workspaceChromeActive gates the workspace tabs.
  const leftTitlebarChromeLayout = useMemo(
    () =>
      resolveLeftTitlebarChromeLayout({
        workspaceChromeActive,
        stackedSidebarOpen,
        creationLayoutActive,
        sidebarOpen
      }),
    [workspaceChromeActive, stackedSidebarOpen, creationLayoutActive, sidebarOpen]
  )

  // Fit terminals before paint in the width-change frame to avoid transient wrong sizes.
  useLayoutEffect(() => {
    window.dispatchEvent(new CustomEvent(SYNC_FIT_PANES_EVENT))
  }, [sidebarOpen, rightSidebarOpen, appRailWidth])

  const titlebarLeftControlsRef = useRef<HTMLDivElement | null>(null)
  const [collapsedSidebarHeaderWidth, setCollapsedSidebarHeaderWidth] = useState(0)
  useLayoutEffect(() => {
    const controls = titlebarLeftControlsRef.current
    if (!controls) {
      return
    }

    const updateWidth = (): void => {
      setCollapsedSidebarHeaderWidth(controls.getBoundingClientRect().width)
    }

    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(controls)
    return () => observer.disconnect()
  }, [
    isFullScreen,
    showTitlebarAppNameSetting,
    showSidebar,
    leftTitlebarChromeLayout.isFloating,
    sidebarOpen,
    appRailWidth
  ])

  const showTitlebarAppName = showTitlebarAppNameSetting !== false
  const effectiveCollapsedSidebarHeaderWidth = Math.max(
    0,
    collapsedSidebarHeaderWidth - appRailWidth
  )
  // Under a view-only bot's page, the workspace's panels would read as the bot's.
  const showRightSidebarControls = canShowRightSidebarForView(activeView) && !viewOnlyPageOpen
  const showTitlebarExpandButton = workspaceChromeActive && !hasTabBar && effectiveActiveTabExpanded
  const statusBarShown = statusBarVisible && supportsStatusBar
  // Until the session restore picks the active workspace, "none" only means "not yet": no empty-state flash.
  const nothingOpen =
    activeView === 'terminal' &&
    startupSessionHydrated &&
    !hasActiveWorktree &&
    !creationPending &&
    !workspaceWindowMode &&
    !secondarySidebarMode

  return useMemo(
    () => ({
      activeView,
      activePendingCreationId,
      activeTabCanExpand,
      appRailVisible,
      appRailWidth,
      botWindowMode,
      // Tab strips start right of the rail, so they only reserve the header's overhang past it.
      collapsedSidebarHeaderWidth: effectiveCollapsedSidebarHeaderWidth,
      creationLayoutActive,
      creationSurfaceShown,
      showLanding: nothingOpen && !creationSurfaceShown,
      nothingOpen,
      isFullScreen,
      leftSidebarStyle,
      leftTitlebarChromeLayout,
      rightSidebarExplorerView,
      rightSidebarOpen,
      rightSidebarTab,
      shouldMountTerminalWorkbench,
      showSidebar,
      // Keep the pending composer in the same viewport as the workspace it hands off to.
      showRightSidebarControls,
      showTitlebarAppName,
      showTitlebarExpandButton,
      // Whether the list shows (the saved state, except collapsed on a rail page).
      sidebarOpen,
      // The user's saved choice and width; rail pages size the titlebar's left segment from them.
      savedSidebarOpen,
      sidebarWidth,
      listHiddenByRailPage,
      stackedSidebarOpen,
      statusBarShown,
      // Retained workbench panes need a separate visibility condition.
      terminalWorkbenchVisible: workspaceChromeActive,
      titlebarLeftControlsRef,
      viewOnlyPageOpen,
      workspaceChromeActive,
      workspaceWindowMode
    }),
    [
      activePendingCreationId,
      activeTabCanExpand,
      activeView,
      appRailVisible,
      appRailWidth,
      botWindowMode,
      creationLayoutActive,
      creationSurfaceShown,
      effectiveCollapsedSidebarHeaderWidth,
      isFullScreen,
      leftSidebarStyle,
      leftTitlebarChromeLayout,
      listHiddenByRailPage,
      nothingOpen,
      rightSidebarExplorerView,
      rightSidebarOpen,
      rightSidebarTab,
      savedSidebarOpen,
      shouldMountTerminalWorkbench,
      showRightSidebarControls,
      showSidebar,
      showTitlebarAppName,
      showTitlebarExpandButton,
      sidebarOpen,
      sidebarWidth,
      stackedSidebarOpen,
      statusBarShown,
      viewOnlyPageOpen,
      workspaceChromeActive,
      workspaceWindowMode
    ]
  )
}
