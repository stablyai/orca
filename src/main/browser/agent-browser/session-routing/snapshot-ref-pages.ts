import { BrowserError } from '../../browser-error'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import { assertAgentBrowserOperands } from '../protocol/agent-browser-operands'

/** Remembers which page each worktree's snapshot refs came from, so they never act on another page. */
export class SnapshotRefPages {
  // Each page has its own ref map; a worktree's unpinned refs belong to the page that last minted refs.
  private readonly refPageByWorktree = new Map<string | undefined, string>()

  constructor(
    private readonly browserManager: Pick<
      BrowserManager,
      'getWebContentsIdByTabId' | 'getWorktreeIdForTab'
    >
  ) {}

  recordRefPage(browserPageId: string): void {
    this.refPageByWorktree.set(
      this.browserManager.getWorktreeIdForTab(browserPageId),
      browserPageId
    )
  }

  // Reject flag-like operands on typed commands and verify unpinned refs belong to the targeted page.
  assertElementTargets(
    browserPageId: string,
    options: { elements?: readonly (string | undefined)[]; allowFlagElements?: boolean },
    pinnedPage: boolean
  ): void {
    if (!options.elements) {
      return
    }
    if (!options.allowFlagElements) {
      assertAgentBrowserOperands('Element selector', options.elements)
    }
    if (!pinnedPage) {
      this.assertRefsFromPage(browserPageId, options.elements)
    }
  }

  // Refs are numbered per page, so another page's ref would silently match an element here.
  private assertRefsFromPage(
    browserPageId: string,
    elements: readonly (string | undefined)[]
  ): void {
    const ref = elements.find((element) => element !== undefined && isSnapshotRef(element))
    if (!ref) {
      return
    }
    const snapshotPageId = this.refPageByWorktree.get(
      this.browserManager.getWorktreeIdForTab(browserPageId)
    )
    if (!snapshotPageId || snapshotPageId === browserPageId) {
      return
    }
    // The latest snapshot may have been a pinned look elsewhere, so the snapshot hint comes first.
    const pinnedRetry = this.browserManager.getWebContentsIdByTabId().has(snapshotPageId)
      ? `, or pass --page ${snapshotPageId} if ${ref} came from that page's snapshot`
      : ''
    throw new BrowserError(
      'browser_stale_ref',
      `The latest snapshot was of page ${snapshotPageId}, not the current tab (page ${browserPageId}), so ${ref} may point at the wrong element. Run snapshot to get refs for page ${browserPageId}${pinnedRetry}.`
    )
  }
}

// agent-browser reads `@e3`, `ref=e3` and bare `e3` as snapshot refs.
export function isSnapshotRef(element: string): boolean {
  return /^(?:@|ref=)?e\d+$/.test(element)
}
