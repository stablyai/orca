import { syncRuntimeBrowserTabsForWorktree } from '../../session-lifecycle/projection/server-popup-browser-tabs'
import { toWireTabList } from '../person/person-workspace-target'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as Publication } from './session-tabs-change-publication'
import { MobileBrowserTabOwnership } from '../restoration/mobile-browser-tab-ownership'
import { HeadlessMobileTabPreservation } from '../restoration/mobile-session-preservation'
import { OrcaRuntimeWithSyncMobileSessionTabs } from '../restoration/mobile-session-reconciliation'
import { RendererRetiredTerminalTabs } from '../restoration/renderer-retired-terminal-tabs'
import type { RuntimeMobileSessionTabsRemovedResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  emitAbsorbedAliasReplacements,
  emitMobileSessionTabSnapshotsForWorktrees,
  resolveRuntimeLocalStructuredSessionSnapshotDestination
} from '../restoration/mobile-session-structured-alias-merge'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import type {
  ClientHostedBrowserRow,
  ClientHostedBrowserRowsEvent
} from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'

/** Tells session-tab clients that a workspace's tabs changed or went away. */
export abstract class RuntimeMobileSessionTabNotifications extends OrcaRuntimeWithSyncMobileSessionTabs {
  protected abstract getListedBrowserTabsByPageId(
    ...args: Parameters<Publication['getListedBrowserTabsByPageId']>
  ): ReturnType<Publication['getListedBrowserTabsByPageId']>
  protected abstract notifyMobileSessionTabsChangedNow(
    ...args: Parameters<Publication['notifyMobileSessionTabsChangedNow']>
  ): ReturnType<Publication['notifyMobileSessionTabsChangedNow']>

  protected readonly mobileBrowserTabs = new MobileBrowserTabOwnership({
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    getAcceptedRendererSnapshot: (worktreeId) =>
      this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId),
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow()
  })

  protected readonly rendererRetiredTerminalTabs = new RendererRetiredTerminalTabs({
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    isTerminalCreatePending: (worktreeId, tabId) =>
      this.pendingMobileTerminalCreatesByKey.has(`${worktreeId}::${tabId}`),
    hasLiveRuntimeOwnedPty: (worktreeId, tab) =>
      this.hasLiveRuntimeSessionOwnedPtyBinding(worktreeId, tab),
    clearRuntimeOwnership: (worktreeId, snapshot, parentTabId) =>
      this.clearRuntimeSessionOwnershipForMobileTab(worktreeId, snapshot, parentTabId),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOf: (pty) => this.paneOfPty(pty),
    setPairedRendererOwnership: (ptyId, owned) =>
      this.setPairedRendererSessionOwnership(ptyId, owned)
  })

  protected readonly headlessTabPreservation = new HeadlessMobileTabPreservation(
    this.mobileBrowserTabs,
    this.rendererRetiredTerminalTabs,
    {
      getClientPage: (browserPageId) => getRuntimeBrowserPageRegistry(this).getPage(browserPageId),
      hasOffscreenBrowserBackend: () => Boolean(this.offscreenBrowserBackend),
      getBrowserBridge: () => this.agentBrowserBridge,
      getListedBrowserTabsByPageId: (worktreeId) => this.getListedBrowserTabsByPageId(worktreeId),
      isTerminalCreatePending: (worktreeId, tabId) =>
        this.pendingMobileTerminalCreatesByKey.has(`${worktreeId}::${tabId}`),
      hasLiveRuntimeOwnedPty: (worktreeId, tab) =>
        this.hasLiveRuntimeSessionOwnedPtyBinding(worktreeId, tab),
      hasServeOrSshOwnedPty: (worktreeId, tab) =>
        this.hasLiveOrPersistedServeOrSshOwnedPtyBinding(worktreeId, tab)
    }
  )

  resolveLocalStructuredSessionSnapshotWorktreeId(worktreeId: string): string {
    return this.mobileSessionTabsByWorktree.has(worktreeId)
      ? worktreeId
      : (this.resolveLocalStructuredSessionSnapshotDestination(worktreeId) ?? worktreeId)
  }

  resolveLocalStructuredSessionSnapshotDestination(worktreeId: string): string | null {
    const { mobileSessionTabsByWorktree: tabs, workspaceSessions: ws, store } = this
    return resolveRuntimeLocalStructuredSessionSnapshotDestination(tabs, ws, store, worktreeId)
  }

  /** Serves a hydrating host renderer; the publisher counts this as a delivery, not a read. */
  listClientHostedBrowserRows = (): ClientHostedBrowserRowsEvent[] =>
    this.clientHostedBrowserRows.deliverHydrationSnapshot()

  /** The row this server's window shows for a client-placed page; phones name its desktop from it. */
  describeClientHostedBrowserPage = (browserPageId: string): ClientHostedBrowserRow | undefined =>
    this.clientHostedBrowserRows.row(browserPageId)

  protected notifyMobileSessionTabsRemoved(worktreeId: string): void {
    this.savedConversationTitles.forgetWorkspace(worktreeId)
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
