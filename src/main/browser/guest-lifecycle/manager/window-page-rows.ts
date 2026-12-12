// Main-written session rows of the window's own pages (layout-owner path): who to tell when a page's
// row fields change, and each tab's mute, which outlives its freed pages as the window's tab strip does.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'

export class WindowPageRows {
  private listener: ((worktreeId: string) => void) | null = null
  /** Muted tab id → its workspace, which a clear refreshes. */
  private readonly mutedBrowserTabs = new Map<string, string | null>()

  setListener(listener: ((worktreeId: string) => void) | null): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    this.listener = listener
  }

  /** Whether anything reads window pages' rows; off, window pages cost nothing extra. */
  get observed(): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    return this.listener !== null
  }

  changed(worktreeId: string | null | undefined): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (!worktreeId) {
      return
    }
    try {
      this.listener?.(worktreeId)
    } catch (error) {
      console.error('[browser-manager] window page row listener failed', error)
    }
  }

  /** The window reloaded or closed: its tabs start unmuted, as its tab strip does. Their workspaces'
   *  rows refresh, since a windowless host keeps serving them. */
  clearTabMutes(): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    const worktreeIds = new Set(this.mutedBrowserTabs.values())
    this.mutedBrowserTabs.clear()
    for (const worktreeId of worktreeIds) {
      this.changed(worktreeId)
    }
  }

  forgetTab(browserTabId: string): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    this.mutedBrowserTabs.delete(browserTabId)
  }

  isTabMuted(browserTabId: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    return this.mutedBrowserTabs.has(browserTabId)
  }

  setTabMuted(browserTabId: string, muted: boolean, worktreeId: string | null | undefined): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (muted === this.mutedBrowserTabs.has(browserTabId)) {
      return
    }
    if (muted) {
      this.mutedBrowserTabs.set(browserTabId, worktreeId ?? null)
    } else {
      this.mutedBrowserTabs.delete(browserTabId)
    }
    this.changed(worktreeId)
  }
}

export function recordWindowPageAudioMuted(
  manager: {
    getWorkspaceIdForPage(pageId: string): string | null | undefined
    getWorktreeIdForTab(pageId: string): string | null | undefined
    windowPageRows: Pick<WindowPageRows, 'setTabMuted'>
  },
  args: { browserPageId: string; muted: boolean; browserTabId?: unknown; worktreeId?: unknown },
  hasGuest: boolean
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || (typeof args.browserTabId !== 'string' && !hasGuest)) {
    return false
  }
  // Older windows name only the page: its live registration names the tab and workspace.
  const tabId =
    typeof args.browserTabId === 'string'
      ? args.browserTabId
      : (manager.getWorkspaceIdForPage(args.browserPageId) ?? args.browserPageId)
  const worktreeId =
    typeof args.worktreeId === 'string'
      ? args.worktreeId
      : (manager.getWorktreeIdForTab(args.browserPageId) ?? null)
  manager.windowPageRows.setTabMuted(tabId, args.muted, worktreeId)
  return true
}
