import { useEffect } from 'react'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { useAppStore } from '../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '../../store/types'
import {
  observeTitleBarDialogs,
  resolveTitleBarOverlaySurface,
  syncTitleBarOverlayColors
} from './sync-title-bar-overlay-colors'
import type { AppChromeLayout } from './use-app-chrome-layout'
import type { WindowControlsOverlayState } from './use-window-controls-overlay'

const ROOT_THEME_ATTRIBUTES = [
  'class',
  'style',
  'data-plugin-app-theme',
  'data-terminal-pane-scheme',
  'data-window-material',
  'data-theme-background'
]

function findTopRightGroupId(node: TabGroupLayoutNode | undefined): string | null {
  let current = node
  while (current && current.type !== 'leaf') {
    current = current.direction === 'horizontal' ? current.second : current.first
  }
  return current?.groupId ?? null
}

function selectTopRightTabStripKey(state: AppState): string | null {
  const worktreeId = state.activeWorktreeId
  if (!worktreeId) {
    return null
  }
  const groups = state.groupsByWorktree[worktreeId]
  const topRightGroupId =
    findTopRightGroupId(state.layoutByWorktree[worktreeId]) ?? groups?.[0]?.id ?? null
  if (!topRightGroupId) {
    return null
  }
  const group = groups?.find((candidate) => candidate.id === topRightGroupId)
  const activeTabId = group?.activeTabId ?? null
  const activeTab = activeTabId
    ? state.unifiedTabsByWorktree[worktreeId]?.find(
        (candidate) => candidate.groupId === topRightGroupId && candidate.id === activeTabId
      )
    : undefined
  const tabKind =
    activeTab && (isStructuredTab(activeTab) || activeTab.contentType === 'room')
      ? 'chat'
      : activeTab?.contentType === 'terminal'
        ? 'terminal'
        : 'default'
  return `${topRightGroupId}:${tabKind}`
}

/** Single owner that keeps the native Window Controls Overlay matched to the surface painted behind it. */
export function TitleBarOverlaySync({
  layout,
  nativeControls
}: {
  layout: AppChromeLayout
  nativeControls: WindowControlsOverlayState
}): null {
  const cardBelowHeader = layout.appRailWidth > 0 && layout.leftTitlebarChromeLayout.isFloating
  const surface = resolveTitleBarOverlaySurface({
    leadingOnly: nativeControls.leading > 0 && nativeControls.trailing === 0,
    showSidebar: layout.showSidebar,
    sidebarOpen: layout.sidebarOpen,
    showRightSidebarControls: layout.showRightSidebarControls,
    rightSidebarOpen: layout.rightSidebarOpen,
    workspaceChromeActive: layout.workspaceChromeActive,
    creationLayoutActive: layout.creationLayoutActive,
    cardBelowHeader,
    stackedSidebarOpen: layout.stackedSidebarOpen
  })
  const tabStripKey = useAppStore((state) =>
    surface === 'tab-strip' ? selectTopRightTabStripKey(state) : null
  )
  // Wrapped tabs put an empty title bar behind the controls instead of the strip.
  const wrapTabs = useAppStoreKey('settings', (settings) => settings?.wrapWorkspaceTabs === true)
  const topRightGroupId = tabStripKey ? tabStripKey.slice(0, tabStripKey.lastIndexOf(':')) : null
  const leftSidebarTint = layout.leftSidebarStyle?.['--worktree-sidebar']

  useEffect(observeTitleBarDialogs, [])

  useEffect(() => {
    syncTitleBarOverlayColors({ surface, topRightGroupId })
  }, [surface, topRightGroupId, tabStripKey, leftSidebarTint, wrapTabs])

  useEffect(() => {
    // Re-sync when root theme, plugin palette, terminal pane surface, or window backdrop attributes change.
    const observer = new MutationObserver(() => {
      syncTitleBarOverlayColors()
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ROOT_THEME_ATTRIBUTES
    })
    return () => observer.disconnect()
  }, [])

  return null
}
