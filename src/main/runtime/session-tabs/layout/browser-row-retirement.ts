import { retireMobileSessionTabSelection } from './mobile-session-tab-selection'
import { publicationEpochAfterHeadlessBrowserClose } from '../restoration/mobile-session-publication-epoch'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

export type BrowserRowRetirementHost = {
  /** Whether a saved tab held the page and closed with it. */
  closeSaved(worktreeId: string, pageId: string): boolean
  republishClientRows(worktreeId: string): void
  getRows(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  publish(worktreeId: string, rows: RuntimeMobileSessionTabsSnapshot): void
}

/** Takes a gone browser page's row out of the session tabs. */
export class BrowserRowRetirement {
  constructor(private readonly host: BrowserRowRetirementHost) {}

  retire(
    worktreeId: string,
    browserPageId: string,
    options?: { skipSavedClose?: boolean }
  ): boolean {
    // A saved tab is a row clients list even before its page starts.
    const savedTabClosed = options?.skipSavedClose
      ? false
      : this.host.closeSaved(worktreeId, browserPageId)
    // Retract client-page rows before the snapshot guard; worktree removal may already have dropped the snapshot.
    this.host.republishClientRows(worktreeId)
    const snapshot = this.host.getRows(worktreeId)
    if (!snapshot) {
      return savedTabClosed
    }
    const retiredTab = snapshot.tabs.find(
      (candidate): candidate is RuntimeMobileSessionBrowserTab =>
        candidate.type === 'browser' && candidate.browserPageId === browserPageId
    )
    if (!retiredTab) {
      return savedTabClosed
    }
    const nextTabs = snapshot.tabs.filter((candidate) => candidate.id !== retiredTab.id)
    const nextSnapshot = retireMobileSessionTabSelection(
      {
        ...snapshot,
        publicationEpoch: publicationEpochAfterHeadlessBrowserClose(snapshot.publicationEpoch),
        snapshotVersion: snapshot.snapshotVersion + 1
      },
      nextTabs,
      new Set([retiredTab.id, retiredTab.browserWorkspaceId])
    )
    this.host.publish(worktreeId, nextSnapshot)
    return true
  }
}
