// A desktop's own browser tab in a server workspace: every page in this desktop's webview (L315).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { AppState } from '@/store/types'

export type DesktopBrowserPages = Partial<
  Pick<
    AppState,
    | 'unifiedTabsByWorktree'
    | 'browserTabsByWorktree'
    | 'browserPagesByWorkspace'
    | 'remoteBrowserPageHandlesByPageId'
  >
>

/** Pages this desktop's webview runs: marked local outright (unset is a host's), with no host handle. */
export function areDesktopPages(
  state: DesktopBrowserPages,
  pages: readonly Pick<BrowserPage, 'id' | 'browserRuntimeEnvironmentId'>[]
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  return (
    pages.length > 0 &&
    pages.every(
      (page) =>
        page.browserRuntimeEnvironmentId === null &&
        !state.remoteBrowserPageHandlesByPageId?.[page.id]
    )
  )
}

/** Whether the browser tab record's pages are all this desktop's. */
export function isDesktopOwnBrowserTab(
  state: DesktopBrowserPages,
  worktreeId: string,
  browserTabId: string
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const known = state.browserTabsByWorktree?.[worktreeId]?.some((tab) => tab.id === browserTabId)
  return (
    known === true && areDesktopPages(state, state.browserPagesByWorkspace?.[browserTabId] ?? [])
  )
}

/** Whether every tab-bar entry named is a desktop-own browser tab. */
export function areDesktopOwnBrowserEntries(
  state: DesktopBrowserPages,
  worktreeId: string,
  tabIds: readonly string[]
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const rows = state.unifiedTabsByWorktree?.[worktreeId] ?? []
  return (
    tabIds.length > 0 &&
    tabIds.every((tabId) => {
      const row = rows.find((tab) => tab.id === tabId)
      return (
        row?.contentType === 'browser' && isDesktopOwnBrowserTab(state, worktreeId, row.entityId)
      )
    })
  )
}
