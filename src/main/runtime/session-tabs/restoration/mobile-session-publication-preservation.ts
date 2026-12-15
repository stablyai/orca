import {
  isServerPopupSessionTab,
  shouldPreserveServerBrowserSessionTab,
  syncRuntimeBrowserTabsForWorktree
} from '../../session-lifecycle/projection/server-popup-browser-tabs'
import { toWireTabList, windowOwns } from '../person/person-workspace-target'
<<<<<<< HEAD
import type { TopoRuntimeWithScheduleMobileSessionTabsChanged as ScheduleMobileSessionTabsChangedMethods } from '../publication/session-tabs-change-publication'
import { TopoRuntimeWithMergePreservedHeadlessMobileSessionTabs } from './mobile-session-preservation'
=======
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as Publication } from '../publication/session-tabs-change-publication'
import { OrcaRuntimeWithMergePreservedHeadlessMobileSessionTabs } from './mobile-session-preservation'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionSnapshotTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsRemovedResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import {
  emitAbsorbedAliasReplacements,
  emitMobileSessionTabSnapshotsForWorktrees
} from './mobile-session-structured-alias-merge'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'
import { sameRuntimeBrowserPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import type {
  ClientHostedBrowserRow,
  ClientHostedBrowserRowsEvent
} from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'

export abstract class TopoRuntimeWithStoredMobileSnapshotHasStalePreservedTab extends TopoRuntimeWithMergePreservedHeadlessMobileSessionTabs {
  protected abstract getListedBrowserTabsByPageId(
    ...args: Parameters<Publication['getListedBrowserTabsByPageId']>
  ): ReturnType<Publication['getListedBrowserTabsByPageId']>
  protected abstract notifyMobileSessionTabsChangedNow(
    ...args: Parameters<Publication['notifyMobileSessionTabsChangedNow']>
  ): ReturnType<Publication['notifyMobileSessionTabsChangedNow']>

  // Accepted renderer resends must still prune preserved runtime tabs whose live/durable binding or browser page disappeared.
  protected storedMobileSnapshotHasStalePreservedTab(
    existing: RuntimeMobileSessionTabsSnapshot,
    rendererTabIdentityKeys: ReadonlySet<string>
  ): boolean {
    return existing.tabs.some(
      (tab) =>
        !getMobileSessionSnapshotTabIdentityKeys(tab).some((id) =>
          rendererTabIdentityKeys.has(id)
        ) && !this.shouldPreserveHeadlessMobileSessionTab(existing, tab)
    )
  }

  protected collectPreservedHeadlessMobileSessionTabs(
    existing: RuntimeMobileSessionTabsSnapshot,
    incoming?: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionSnapshotTab[] {
    const incomingIds = new Set(
      incoming?.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab)) ?? []
    )
    // Even headless-built bases must drop renderer-durably-closed tabs on first publication after restart (STA-4897).
    const retiredTabIds =
      incoming && this.isHeadlessBuiltMobileSessionPublicationBase(existing.publicationEpoch)
        ? new Set(this.listRendererRetiredTerminalTabs(incoming, existing).map(({ tab }) => tab.id))
        : null
    return existing.tabs.filter((tab) => {
      if (getMobileSessionSnapshotTabIdentityKeys(tab).some((id) => incomingIds.has(id))) {
        return false
      }
      if (
        tab.type === 'terminal' &&
        retiredTabIds?.has(tab.id) &&
        !this.hasLiveOrPersistedServeOrSshOwnedPtyBinding(existing.worktree, tab)
      ) {
        return false
      }
      return this.shouldPreserveHeadlessMobileSessionTab(existing, tab)
    })
  }

  protected shouldPreserveHeadlessMobileSessionTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionSnapshotTab
  ): boolean {
    if (tab.type === 'agent-session') {
      return true
    }
    if (tab.type === 'browser') {
      const liveClientPage =
        typeof tab.browserPageId === 'string'
          ? getRuntimeBrowserPageRegistry(this).getPage(tab.browserPageId)
          : undefined
      if (
        liveClientPage?.workspaceId === snapshot.worktree &&
        tab.placement?.kind === 'client' &&
        sameRuntimeBrowserPlacement(liveClientPage.placement, tab.placement)
      ) {
        return true
      }
      // Viewer-streamed popups, offscreen browsers, and out-of-process engine tabs live outside the renderer.
      return shouldPreserveServerBrowserSessionTab({
        worktreeId: snapshot.worktree,
        tab,
        hasOffscreenBackend: Boolean(this.offscreenBrowserBackend),
        isHeadlessPublicationBase: this.isHeadlessBuiltMobileSessionPublicationBase(
          snapshot.publicationEpoch
        ),
        isHeadlessOwnedBrowserTab: this.isHeadlessOwnedMobileBrowserTab(snapshot, tab),
        getListedTabsByPageId: () => this.getListedBrowserTabsByPageId(snapshot.worktree),
        bridge: this.agentBrowserBridge
      })
    }
    if (tab.type !== 'terminal') {
      return false
    }
    if (this.pendingMobileTerminalCreatesByKey.has(`${snapshot.worktree}::${tab.parentTabId}`)) {
      return true
    }
    // Broad terminal preservation applies only to headless-built snapshots; renderer-based merges require live/durable serve/SSH evidence or closed renderer tabs resurrect.
    return (
      this.isHeadlessBuiltMobileSessionPublicationBase(snapshot.publicationEpoch) ||
      this.hasLiveRuntimeSessionOwnedPtyBinding(snapshot.worktree, tab) ||
      this.hasLiveOrPersistedServeOrSshOwnedPtyBinding(snapshot.worktree, tab)
    )
  }

  protected isHeadlessMobileSessionPublication(publicationEpoch: string): boolean {
    return (
      publicationEpoch.startsWith('headless:') ||
      publicationEpoch.startsWith('headless-hydrated:') ||
      publicationEpoch.includes(':headless-merge:')
    )
  }

  // Headless-merge suffixes do not change the base publisher; renderer-based snapshots must retain renderer ownership.
  protected isHeadlessBuiltMobileSessionPublicationBase(publicationEpoch: string): boolean {
    return isHeadlessBuiltPublication(publicationEpoch)
  }

  protected getAcceptedRendererIdentityKeysForMobileSessionSnapshot(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): ReadonlySet<string> | null {
    const baseEpoch = snapshot.publicationEpoch.split(':headless-merge:')[0]
    const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(snapshot.worktree)
    return accepted?.publicationEpoch === baseEpoch ? accepted.rendererTabIdentityKeys : null
  }

  protected isHeadlessOwnedMobileBrowserTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean {
    if (this.isHeadlessBuiltMobileSessionPublicationBase(snapshot.publicationEpoch)) {
      return true
    }
    const rendererTabIdentityKeys =
      this.getAcceptedRendererIdentityKeysForMobileSessionSnapshot(snapshot)
    if (rendererTabIdentityKeys) {
      return !getMobileSessionSnapshotTabIdentityKeys(tab).some((id) =>
        rendererTabIdentityKeys.has(id)
      )
    }
    return false
  }

  protected isRendererOwnedMobileBrowserTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean {
    // A closed window's webviews are gone, so its rows need live pages like any other.
    if (
      tab.placement?.kind === 'client' ||
      isServerPopupSessionTab(tab) ||
      !windowOwns(snapshot.worktree) ||
      !this.hasAuthoritativeWindow()
    ) {
      return false
    }
    return !this.isHeadlessOwnedMobileBrowserTab(snapshot, tab)
  }

  protected getRendererOwnedBrowserPageIds(worktreeId: string): Set<string> {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    return new Set(
      snapshot?.tabs.flatMap((tab) =>
        tab.type === 'browser' &&
        tab.browserPageId &&
        this.isRendererOwnedMobileBrowserTab(snapshot, tab)
          ? [tab.browserPageId]
          : []
      )
    )
  }

  // Headless publications re-stamp on page retirement; renderer publications keep their publisher epoch.
  protected getMobileSessionPublicationEpochAfterHeadlessBrowserClose(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): string {
    return this.isHeadlessBuiltMobileSessionPublicationBase(snapshot.publicationEpoch)
      ? `headless:${Date.now().toString(36)}`
      : this.getMergedMobileSessionPublicationEpoch(snapshot, [])
  }

  protected getMergedMobileSessionPublicationEpoch(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    _preservedTabs: readonly RuntimeMobileSessionSnapshotTab[]
  ): string {
    // Strip prior merge suffixes so repeated merges keep an idempotent epoch.
    // Epoch identifies publisher generation; content changes use snapshotVersion. Content hashes would oscillate identity and fence later rows.
    return snapshot.publicationEpoch.split(':headless-merge:')[0]
  }

  /** Serves a hydrating host renderer; the publisher counts this as a delivery, not a read. */
  listClientHostedBrowserRows = (): ClientHostedBrowserRowsEvent[] =>
    this.clientHostedBrowserRows.deliverHydrationSnapshot()

  /** The row this server's window shows for a client-placed page; phones name its desktop from it. */
  describeClientHostedBrowserPage = (browserPageId: string): ClientHostedBrowserRow | undefined =>
    this.clientHostedBrowserRows.row(browserPageId)

  protected notifyMobileSessionTabsRemoved(worktreeId: string): void {
    this.agentProjections.senders.retireScope(worktreeId)
    const removed: RuntimeMobileSessionTabsRemovedResult = {
      worktree: worktreeId,
      publicationEpoch: `removed:${Date.now().toString(36)}`,
      snapshotVersion: 0,
      removed: true,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: []
    }
    const changeSequence = ++this.mobileSessionTabsChangeSequence
    // A teammate's own workspace goes out as their Home, to their devices alone.
    const wire = toWireTabList(removed)
    const listeners = this.selectMobileSessionTabsListeners(
      wire.frame.worktree,
      undefined,
      undefined,
      wire.list
    )
    for (const subscription of listeners) {
      if (!this.mobileSessionTabListeners.has(subscription)) {
        continue
      }
      const projected = this.clientSessionTabSelections.project(
        removed,
        subscription.clientNavigationId
      )
      subscription.listener(toWireTabList(projected).frame, changeSequence)
    }
    this.clientHostedPageReconciliation.forgetWorktree(worktreeId)
    this.clientSessionTabSelections.forgetWorktree(worktreeId)
  }

  protected emitAbsorbedMobileSessionAliases(
    absorbedAliases: ReadonlyMap<string, readonly string[]>,
    changedWorktrees: Set<string>
  ): void {
    emitAbsorbedAliasReplacements(absorbedAliases, changedWorktrees, {
      getSnapshot: (id) => this.mobileSessionTabsByWorktree.get(id),
      hasInterestedListeners: (id) => this.selectMobileSessionTabsListeners(id).length > 0,
      hasSnapshot: (id) => this.mobileSessionTabsByWorktree.has(id),
      cancelScheduled: (id) => this.cancelScheduledMobileSessionTabsChanged(id),
      createDelivery: () => {
        const deliver = this.createMobileSessionTabsDelivery()
        return (snapshot) =>
          deliver(
            this.toMobileSessionTabsResult(snapshot),
            ++this.mobileSessionTabsChangeSequence,
            undefined,
            undefined,
            'reconciliation'
          )
      },
      notifyRemoved: (id) => this.notifyMobileSessionTabsRemoved(id)
    })
  }

  protected emitChangedMobileSessionTabWorktrees(
    worktreeIds: Iterable<string>,
    delivery?: 'reconciliation',
    desktopChatOnly = false
  ): void {
    emitMobileSessionTabSnapshotsForWorktrees(
      worktreeIds,
      {
        hasListeners: () => this.mobileSessionTabListeners.size > 0,
        selectListeners: (id) => this.selectMobileSessionTabsListeners(id),
        getSnapshot: (id) => this.mobileSessionTabsByWorktree.get(id),
        toResult: (snapshot) =>
          this.toMobileSessionTabsResult(
            desktopChatOnly
              ? { ...snapshot, tabs: snapshot.tabs.filter((tab) => tab.type === 'agent-session') }
              : snapshot
          ),
        nextSequence: () => ++this.mobileSessionTabsChangeSequence,
        createDelivery: () => this.createMobileSessionTabsDelivery()
      },
      delivery,
      desktopChatOnly ? (s) => s.scope === 'agent-sessions' && s.clientKind !== 'mobile' : undefined
    )
  }

  notifyMobileSessionTabsChanged(worktreeId?: string): void {
    if (!worktreeId) {
      this.clientHostedBrowserRows.publishAll()
      for (const id of new Set([
        ...this.persistedClientHostedBrowserWorktreeIds,
        ...getRuntimeBrowserPageRegistry(this)
          .everyPage()
          .map((page) => page.workspaceId)
      ])) {
        this.persistClientHostedBrowserPagesForWorktree(id)
      }
      this.notifyMobileSessionTabSnapshots()
      return
    }
    // Derive host rows from the page registry's single announcement for every mutation, including quit/recovery.
    this.clientHostedBrowserRows.publish(worktreeId)
    this.persistClientHostedBrowserPagesForWorktree(worktreeId)
    syncRuntimeBrowserTabsForWorktree({
      worktreeId,
      hasOffscreenBackend: Boolean(this.offscreenBrowserBackend),
      hasClientBrowserPages: getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId).length > 0,
      bridge: this.agentBrowserBridge,
      getSnapshot: (id) => this.mobileSessionTabsByWorktree.get(id),
      hydrate: (id, opts) => this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(id, opts),
      reconcile: (id, snapshot) => this.reconcileHeadlessMobileSessionBrowserTabs(id, snapshot)
    })
    // Publish structural changes immediately and cancel superseded coalesced notices.
    this.cancelScheduledMobileSessionTabsChanged(worktreeId)
    this.notifyMobileSessionTabsChangedNow(worktreeId, ++this.mobileSessionTabsChangeSequence)
  }
}
