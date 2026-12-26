import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WindowGraphLifecycleHost } from './window-graph-lifecycle-host'

/** Gives the terminal graph back to the host when no window can publish it. */
export class HeadlessGraphFallback {
  constructor(private readonly host: WindowGraphLifecycleHost) {}

  /** Phone frames held for an unseeded renderer's snapshot are owed once it loses authority. */
  releaseUnseededPhoneFrames(): void {
    for (const worktreeId of this.host.statusReplicas().unseededWorktrees()) {
      this.host.tabLists.scheduleChanged(worktreeId)
    }
  }

  clearRendererTerminals(): void {
    const { terminals } = this.host
    terminals.identity.clearTabs()
    terminals.identity.clearLeaves()
    terminals.clearLeafIndex()
    terminals.identity.clearHandles()
    terminals.identity.clearLeafBindings()
    terminals.clearIncarnationHandles()
    terminals.rejectRendererWaiters()
  }

  endReload(windowId: number): void {
    const { authority, terminals, tabLists } = this.host
    if (authority.shouldRestoreHeadless(windowId)) {
      this.restore()
      return
    }
    authority.status = 'unavailable'
    terminals.setSideEffectConsumerAvailable(false)
    terminals.rememberDetachedLeaves()
    this.clearRendererTerminals()
    terminals.refreshWritable()
    this.releaseUnseededPhoneFrames()
    tabLists.releaseSenderHistoryIfUnobserved()
  }

  restore(): void {
    const { authority, terminals, tabLists } = this.host
    terminals.identity.advanceRendererEpoch()
    authority.publishers.clearForHeadless()
    authority.windowId = HEADLESS_RUNTIME_WINDOW_ID
    authority.status = 'ready'
    authority.rendererGeneration = null
    terminals.setSideEffectConsumerAvailable(false)
    this.clearRendererTerminals()
    terminals.refreshWritable()
    tabLists.inventory.markPublished()
    this.releaseUnseededPhoneFrames()
    this.host.statusReplicas().clear()
    tabLists.releaseSenderHistoryIfUnobserved()

    authority.headlessFallbackAvailable = true
    const surfaces = this.host.startedSurfaces()
    surfaces?.clearWindowContributions()
    // The window's view no longer leads: every workspace falls back to clients or the saved view.
    surfaces?.refreshOwnedRows()
    surfaces?.republish({ force: true })
  }

  restoreIfDetached(): void {
    const { authority } = this.host
    if (
      authority.headlessFallbackAvailable &&
      authority.windowId === null &&
      authority.liveWindowId() === null
    ) {
      authority.pendingHeadlessPromotionWindowId = null
      this.restore()
    }
  }

  // Renderer browser rows are listed only while their window exists; a version bump lets every client apply the drop.
  republishBrowserTabs(): Set<string> {
    const { tabLists } = this.host
    const republished = new Set<string>()
    for (const [worktreeId, snapshot] of tabLists.snapshots) {
      if (snapshot.tabs.some((tab) => tab.type === 'browser')) {
        tabLists.republish(worktreeId)
        republished.add(worktreeId)
      }
    }
    return republished
  }
}
