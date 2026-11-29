// Main-written session rows of the window's own pages (layout-owner path): who to tell when a page's
// row fields change, and each tab's mute, which outlives its freed pages as the window's tab strip does.

export class WindowPageRows {
  private listener: ((worktreeId: string) => void) | null = null
  /** Muted tab id → its workspace, which a clear refreshes. */
  private readonly mutedBrowserTabs = new Map<string, string | null>()

  setListener(listener: ((worktreeId: string) => void) | null): void {
    this.listener = listener
  }

  /** Whether anything reads window pages' rows; off, window pages cost nothing extra. */
  get observed(): boolean {
    return this.listener !== null
  }

  changed(worktreeId: string | null | undefined): void {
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
    const worktreeIds = new Set(this.mutedBrowserTabs.values())
    this.mutedBrowserTabs.clear()
    for (const worktreeId of worktreeIds) {
      this.changed(worktreeId)
    }
  }

  forgetTab(browserTabId: string): void {
    this.mutedBrowserTabs.delete(browserTabId)
  }

  isTabMuted(browserTabId: string): boolean {
    return this.mutedBrowserTabs.has(browserTabId)
  }

  setTabMuted(browserTabId: string, muted: boolean, worktreeId: string | null | undefined): void {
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
