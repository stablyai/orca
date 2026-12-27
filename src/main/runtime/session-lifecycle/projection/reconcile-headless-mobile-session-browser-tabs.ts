import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionSnapshotTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import { normalizeMobileSessionTabSelection } from '../../session-tabs/layout/mobile-session-tab-selection'
import { isHeadlessBuiltPublication } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import type { HeadlessBrowserTabRows } from './headless-browser-tab-rows'
import { headlessBrowserTabsUnchanged } from './mobile-session-browser-equality'
import { withReconciledBrowserTabs } from './mobile-session-browser-group-projection'

export type HeadlessBrowserTabReconciliationHost = {
  hasOffscreenBackend(): boolean
  hasAuthoritativeWindow(): boolean
  getAcceptedRendererIdentityKeys(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): ReadonlySet<string> | null
  isRendererOwnedTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
}

/** Brings a stored session snapshot's browser rows up to date with the pages now running. */
export class HeadlessBrowserTabReconciliation {
  constructor(
    private readonly rows: Pick<HeadlessBrowserTabRows, 'build'>,
    private readonly host: HeadlessBrowserTabReconciliationHost
  ) {}

  // Refresh browser rows/order from the live bridge without rebuilding stable terminal state.
  reconcile(worktreeId: string, existing: RuntimeMobileSessionTabsSnapshot): void {
    const existingBrowserTabs = existing.tabs.filter(
      (tab): tab is RuntimeMobileSessionBrowserTab => tab.type === 'browser'
    )
    if (this.host.hasOffscreenBackend()) {
      return this.reconcileOffscreenOwned(worktreeId, existing, existingBrowserTabs)
    }
    const publishedBrowserTabs = this.rows.build(worktreeId)
    // An attached renderer owns its browser rows; client pages and main-owned popups retire from their own sources.
    const rendererBrowserTabs =
      windowOwns(worktreeId) && this.host.hasAuthoritativeWindow()
        ? existingBrowserTabs.filter(
            (tab) =>
              tab.placement?.kind !== 'client' &&
              !(
                typeof tab.browserPageId === 'string' &&
                browserPopupPageWebContentsId(tab.browserPageId) !== null
              )
          )
        : []
    // Deduplicate overlapping sources by id; newly built rows replace retained rows.
    const liveById = new Map(
      [...rendererBrowserTabs, ...publishedBrowserTabs].map((tab) => [tab.id, tab])
    )
    // Preserve snapshot order so index-based equality does not republish a pure reordering.
    const retainedInOrder = existingBrowserTabs.flatMap((tab) => {
      const live = liveById.get(tab.id)
      return live && liveById.delete(tab.id) ? [live] : []
    })
    const liveBrowserTabs = [...retainedInOrder, ...liveById.values()]
    const liveIds = liveBrowserTabs.map((tab) => tab.id)
    const existingBrowserIds = existingBrowserTabs.map((tab) => tab.id)
    const nonBrowserTabs = existing.tabs.filter((tab) => tab.type !== 'browser')
    // A row's isActive is the list's selection, not the page's: a re-read that changes nothing else
    // stores nothing, so no read supersedes a frame already queued.
    const selected = normalizeMobileSessionTabSelection({
      ...existing,
      tabs: [...nonBrowserTabs, ...liveBrowserTabs]
    }).tabs.filter((tab): tab is RuntimeMobileSessionBrowserTab => tab.type === 'browser')
    if (headlessBrowserTabsUnchanged(selected, existingBrowserTabs)) {
      return
    }
    const nextTabs: RuntimeMobileSessionSnapshotTab[] = [...nonBrowserTabs, ...liveBrowserTabs]
    this.host.storeSnapshot(
      worktreeId,
      withReconciledBrowserTabs(existing, nextTabs, liveIds, new Set(existingBrowserIds))
    )
  }

  // Why: offscreen live pages replace only headless-owned rows; unmounted renderer tabs stay.
  private reconcileOffscreenOwned(
    worktreeId: string,
    existing: RuntimeMobileSessionTabsSnapshot,
    existingBrowserTabs: RuntimeMobileSessionBrowserTab[]
  ): void {
    // Main writes some windows' rows without a renderer snapshot. Paired pages still come from the registry.
    const clientPagesOnly =
      windowOwns(worktreeId) &&
      this.host.hasAuthoritativeWindow() &&
      !isHeadlessBuiltPublication(existing.publicationEpoch) &&
      !this.host.getAcceptedRendererIdentityKeys(existing)
    const existingHeadlessBrowserTabs = existingBrowserTabs.filter((tab) =>
      clientPagesOnly
        ? tab.placement?.kind === 'client'
        : !this.host.isRendererOwnedTab(existing, tab)
    )
    const built = this.rows.build(worktreeId, clientPagesOnly)
    if (existingHeadlessBrowserTabs.length === 0 && built.length === 0) {
      return
    }
    const builtById = new Map(built.map((tab) => [tab.id, tab]))
    // Preserve snapshot order so index-based equality does not republish a pure reordering.
    const retainedInOrder = existingHeadlessBrowserTabs.flatMap((tab) => {
      const live = builtById.get(tab.id)
      return live && builtById.delete(tab.id) ? [live] : []
    })
    const liveBrowserTabs = [...retainedInOrder, ...builtById.values()]
    const selected = normalizeMobileSessionTabSelection({ ...existing, tabs: liveBrowserTabs })
    if (headlessBrowserTabsUnchanged(selected.tabs, existingHeadlessBrowserTabs)) {
      return
    }
    const existingHeadlessBrowserIds = new Set(
      existingHeadlessBrowserTabs.flatMap((tab) => [tab.id, tab.browserWorkspaceId])
    )
    const liveIds = liveBrowserTabs.map((tab) => tab.id)
    const liveIdSet = new Set(liveIds)
    // Newly built rows replace a retained row with the same id.
    const retainedTabs = existing.tabs.filter(
      (tab) =>
        tab.type !== 'browser' ||
        (!existingHeadlessBrowserIds.has(tab.id) && !liveIdSet.has(tab.id))
    )
    const nextTabs: RuntimeMobileSessionSnapshotTab[] = [...retainedTabs, ...liveBrowserTabs]
    this.host.storeSnapshot(
      worktreeId,
      withReconciledBrowserTabs(existing, nextTabs, liveIds, existingHeadlessBrowserIds)
    )
  }
}
