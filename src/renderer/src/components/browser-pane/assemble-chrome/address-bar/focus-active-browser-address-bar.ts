import { isFloatingWorkspacePanelFocused } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import { websiteBrowserPage } from '@/store/pinned-website-browsers'
import type { AppState } from '@/store/types'
import { isWebsitePageKey, websiteIdOfPageKey } from '#shared/browser/pinned-websites'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'

type ActiveBrowserAddressBarFocusState = Pick<
  AppState,
  | 'activeView'
  | 'activeModal'
  | 'activeWorkspaceKey'
  | 'activeWorktreeId'
  | 'activeTabType'
  | 'activeBrowserTabId'
  | 'activeGroupIdByWorktree'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'browserTabsByWorktree'
  | 'browserPagesByWorkspace'
  | 'worktreeNavHistory'
  | 'worktreeNavHistoryIndex'
>

function resolveActiveBrowserWorkspaceId(
  state: ActiveBrowserAddressBarFocusState,
  worktreeId: string,
  allowLegacyFallback: boolean
): string | null {
  const activeTab = selectActiveTabForWorktree(state, worktreeId)
  if (activeTab) {
    return activeTab.contentType === 'browser' ? activeTab.entityId : null
  }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  if (groups.length === 1 && groups[0]?.activeTabId) {
    const fallbackTab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (tab) => tab.id === groups[0].activeTabId
    )
    if (fallbackTab) {
      return fallbackTab.contentType === 'browser' ? fallbackTab.entityId : null
    }
  }
  if (
    allowLegacyFallback &&
    groups.length === 0 &&
    state.activeTabType === 'browser' &&
    state.activeBrowserTabId
  ) {
    return state.activeBrowserTabId
  }
  return null
}

function resolveAddressBarPageId(
  state: ActiveBrowserAddressBarFocusState,
  worktreeId: string,
  workspaceId: string
): string | null {
  const workspace = (state.browserTabsByWorktree[worktreeId] ?? []).find(
    (tab) => tab.id === workspaceId
  )
  if (!workspace) {
    return null
  }
  const pages = state.browserPagesByWorkspace[workspace.id] ?? []
  const activePage = pages.find((page) => page.id === workspace.activePageId) ?? pages[0] ?? null
  if (!activePage || activePage.docLocation) {
    return null
  }
  return activePage.id
}

function resolveOpenWebsitePageId(state: ActiveBrowserAddressBarFocusState): string | null {
  const key = selectOpenPluginPage(state)?.tabKey
  return key && isWebsitePageKey(key)
    ? (websiteBrowserPage(websiteIdOfPageKey(key))?.id ?? null)
    : null
}

const BROWSER_SURFACE_SELECTOR =
  '[data-browser-overlay-tab-id], [data-browser-page-pane-id], [data-browser-chrome-address-slot], [data-browser-keyboard-proxy], [data-browser-find-bar]'

function activeElementOutsideBrowserClaimsFocus(): boolean {
  const activeElement = typeof document !== 'undefined' ? document.activeElement : null
  if (!(activeElement instanceof Element)) {
    return false
  }
  if (
    activeElement.closest(
      '[data-right-sidebar-panel], [data-worktree-sidebar], [data-shortcut-recorder-active]'
    )
  ) {
    return true
  }
  return isEditableTarget(activeElement) && activeElement.closest(BROWSER_SURFACE_SELECTOR) === null
}

/** Focus the focused split's (or floating panel's) active browser address bar; returns true if claimed. */
export function tryFocusActiveBrowserAddressBar(state: ActiveBrowserAddressBarFocusState): boolean {
  if (
    state.activeModal !== 'none' ||
    hasVisibleOverlay({ ignoreMatches: '[role="listbox"], [role="menu"]' }) ||
    activeElementOutsideBrowserClaimsFocus()
  ) {
    return false
  }
  const floatingFocused = isFloatingWorkspacePanelFocused()
  const websitePageId = floatingFocused ? null : resolveOpenWebsitePageId(state)
  if (websitePageId) {
    requestBrowserFocus({ pageId: websitePageId, target: 'address-bar' })
    return true
  }
  const worktreeId = floatingFocused
    ? FLOATING_TERMINAL_WORKTREE_ID
    : state.activeView === 'terminal'
      ? getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
      : null
  if (!worktreeId) {
    return false
  }
  const browserWorkspaceId = resolveActiveBrowserWorkspaceId(state, worktreeId, !floatingFocused)
  if (!browserWorkspaceId) {
    return false
  }
  const pageId = resolveAddressBarPageId(state, worktreeId, browserWorkspaceId)
  if (!pageId) {
    return false
  }
  requestBrowserFocus({ pageId, target: 'address-bar' })
  return true
}
