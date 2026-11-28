// Main-written session rows of the window's own pages (layout-owner path): who to tell when a page's
// row fields change, and each tab's mute, which outlives its freed pages as the window's tab strip does.

export class WindowPageRows {
  private listener: ((worktreeId: string) => void) | null = null
  private readonly mutedBrowserTabIds = new Set<string>()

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

  /** The window reloaded or closed: its tabs start unmuted, as its tab strip does. */
  clearTabMutes(): void {
    this.mutedBrowserTabIds.clear()
  }

  forgetTab(browserTabId: string): void {
    this.mutedBrowserTabIds.delete(browserTabId)
  }

  isTabMuted(browserTabId: string): boolean {
    return this.mutedBrowserTabIds.has(browserTabId)
  }

  setTabMuted(browserTabId: string, muted: boolean, worktreeId: string | null | undefined): void {
    if (muted === this.mutedBrowserTabIds.has(browserTabId)) {
      return
    }
    if (muted) {
      this.mutedBrowserTabIds.add(browserTabId)
    } else {
      this.mutedBrowserTabIds.delete(browserTabId)
    }
    this.changed(worktreeId)
  }
}
