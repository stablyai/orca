import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { syncRuntimeBrowserTabsForWorktree } from '../../session-lifecycle/projection/server-popup-browser-tabs'
import type { HeadlessTabHydration } from '../restoration/headless-tab-hydration'
import type { HeldTabLists } from './held-tab-lists'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { SessionTabListsDeps } from './session-tab-lists-contract'
import type { SessionTabsPublication } from './session-tabs-publication'

type AnnouncedTabLists = {
  readonly lists: HeldTabLists
  readonly listeners: MobileSessionTabListeners
  readonly publication: SessionTabsPublication
  toResult(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsResult
  hydrate: HeadlessTabHydration['hydrate']
}

/** Tells whoever follows a tab list that it changed, with its browser rows brought up to date first. */
export class TabListAnnouncements {
  constructor(
    private readonly deps: Pick<SessionTabListsDeps, 'host' | 'browser'>,
    private readonly tabs: AnnouncedTabLists
  ) {}

  /** Sends these rows as they are, now. */
  emit(snapshot: RuntimeMobileSessionTabsSnapshot): void {
    const { listeners, publication } = this.tabs
    if (listeners.size === 0) {
      return
    }
    publication.createDelivery()(this.tabs.toResult(snapshot), publication.nextSequence())
  }

  // Storing can place a bot's Home; publish what was stored.
  storeAndEmit(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void {
    this.emit(this.tabs.lists.store(worktreeId, snapshot))
  }

  // Refused echo closes need a newer snapshot so clients restore the still-live mirror they already pruned.
  republish(worktreeId: string): void {
    const { lists } = this.tabs
    const snapshot = lists.byWorkspace.get(worktreeId)
    if (snapshot) {
      lists.store(worktreeId, { ...snapshot, snapshotVersion: snapshot.snapshotVersion + 1 })
    }
    this.changed(worktreeId)
  }

  allChanged(): void {
    const { browser } = this.deps
    browser.clearPendingBrowserMetadata()
    browser.clientHostedBrowserRows.publishAll()
    browser.clientBrowserPageSaves.saveAll()
    this.tabs.publication.publishAll()
  }

  changed(worktreeId: string, change?: 'metadata'): void {
    this.publishHostedPages(worktreeId, change)
    this.syncRuntimeBrowserTabs(worktreeId)
    // Publish structural changes immediately and cancel superseded coalesced notices.
    this.tabs.publication.cancelScheduled(worktreeId)
    this.tabs.publication.publishNow(worktreeId)
  }

  // Derive host rows from the page registry's single announcement for every mutation, including quit/recovery.
  private publishHostedPages(worktreeId: string, change?: 'metadata'): void {
    const { browser } = this.deps
    if (change === 'metadata') {
      browser.clientBrowserPageSaves.saveList(worktreeId)
      browser.clientHostedBrowserRows.publish(worktreeId)
      return
    }
    browser.clientHostedBrowserRows.publish(worktreeId)
    browser.clientBrowserPageSaves.save(worktreeId)
    browser.cancelBrowserMetadataChanges(worktreeId)
  }

  private syncRuntimeBrowserTabs(worktreeId: string): void {
    const { host, browser } = this.deps
    syncRuntimeBrowserTabsForWorktree({
      worktreeId,
      hasOffscreenBackend: Boolean(browser.offscreenBrowserBackend),
      hasClientBrowserPages:
        getRuntimeBrowserPageRegistry(host.service).pagesOf(worktreeId).length > 0,
      bridge: browser.agentBrowserBridge,
      getSnapshot: (id) => this.tabs.lists.byWorkspace.get(id),
      hydrate: (id, options) => this.tabs.hydrate(id, options),
      reconcile: (id, snapshot) => browser.headlessBrowserTabs.reconcile(id, snapshot)
    })
  }
}
