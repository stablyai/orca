import { CallerTabLists } from '../person/caller-tab-lists'
import { TabListFileOpen } from '../person/tab-list-file-open'
import { openEditorFileThroughLayoutOwner } from '../../files/editor-open-through-layout-owner'
import { syncRuntimeBrowserTabsForWorktree } from '../../session-lifecycle/projection/server-popup-browser-tabs'
import { toWireTabList } from '../person/person-workspace-target'
import type { RuntimeSessionTabsPublication as Publication } from './runtime-session-tabs-publication'
import { MobileBrowserTabOwnership } from '../restoration/mobile-browser-tab-ownership'
import { HeadlessMobileTabPreservation } from '../restoration/mobile-session-preservation'
import { OrcaRuntimeWithSyncMobileSessionTabs } from '../restoration/mobile-session-reconciliation'
import { RendererRetiredTerminalTabs } from '../restoration/renderer-retired-terminal-tabs'
import type { RuntimeMobileSessionTabsRemovedResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { resolveRuntimeLocalStructuredSessionSnapshotDestination } from '../restoration/mobile-session-structured-alias-merge'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import type {
  ClientHostedBrowserRow,
  ClientHostedBrowserRowsEvent
} from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'

/** Tells session-tab clients that a workspace's tabs changed or went away, and names the list a
 *  caller's write lands in. */
export abstract class RuntimeMobileSessionTabNotifications extends OrcaRuntimeWithSyncMobileSessionTabs {
  protected abstract getListedBrowserTabsByPageId(
    ...args: Parameters<Publication['getListedBrowserTabsByPageId']>
  ): ReturnType<Publication['getListedBrowserTabsByPageId']>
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
      this.sessionPtyOwnership.hasLiveRuntimeSessionBinding(worktreeId, tab),
    clearRuntimeOwnership: (worktreeId, snapshot, parentTabId) =>
      this.sessionPtyOwnership.releaseTab(worktreeId, snapshot, parentTabId),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOf: (pty) => this.paneOfPty(pty),
    setPairedRendererOwnership: (ptyId, owned) =>
      this.pairedRendererTerminals.setOwned(ptyId, owned)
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
        this.sessionPtyOwnership.hasLiveRuntimeSessionBinding(worktreeId, tab),
      hasServeOrSshOwnedPty: (worktreeId, tab) =>
        this.sessionPtyOwnership.hasLiveOrPersistedServeOrSshBinding(worktreeId, tab)
    }
  )

  readonly callerTabLists = new CallerTabLists({
    getBots: () => this.store?.getBots?.() ?? [],
    explicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
    resolveWorkspace: (selector) => this.resolveWorkspaceSelector(selector),
    teammateOfTerminal: (handle) => this.teammateOfTerminalHandle(handle)
  })

  readonly tabListFiles = new TabListFileOpen(
    {
      getBots: () => this.store?.getBots?.() ?? [],
      resolveWorkspace: (selector) => this.resolveWorkspaceSelector(selector),
      openInWindow: (selector, { relativePath, mode, oldPath }) =>
        mode === 'diff'
          ? this.openMobileDiff(selector, relativePath, false, 'caller', oldPath)
          : this.openMobileFile(selector, relativePath, 'caller'),
      openInLayout: (opening) =>
        openEditorFileThroughLayoutOwner(
          {
            applyLayoutCommand: (command) => this.applyLayoutCommand(command),
            groupFor: (id) => this.editorOpenGroupFor(id),
            openInWindow: () => {
              throw new Error('renderer_unavailable')
            }
          },
          opening
        ),
      republishFromSaved: (list) => {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list, { force: true })
        this.notifyMobileSessionTabsChanged(list)
      },
      getRows: (list) => this.mobileSessionTabsByWorktree.get(list),
      listTabs: (...tabs) => this.listMobileSessionTabs(...tabs),
      showToCaller: (worktreeId, tabId, caller) =>
        this.activateMobileSessionTab(`id:${worktreeId}`, tabId, undefined, {
          person: caller.person,
          navigation: 'caller',
          clientNavigationId: caller.clientNavigationId
        })
    },
    this.teammateWorkspaceFrames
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
    this.cancelBrowserMetadataChanges(worktreeId)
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
    const changeSequence = this.sessionTabsPublication.nextSequence()
    // A teammate's own workspace goes out as their Home, to their devices alone.
    const wire = toWireTabList(removed)
    const listeners = this.mobileSessionTabListeners.select(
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
    this.sidebarFacts?.workspaceActivity.refreshWorkspaces([worktreeId])
    this.closedTabs.drop(worktreeId)
  }

  notifyMobileSessionTabsChanged(worktreeId?: string, change?: 'metadata'): void {
    if (!worktreeId) {
      this.pendingBrowserMetadata.clear()
      this.browserMetadataChanges.dispose()
      this.clientHostedBrowserRows.publishAll()
      this.clientBrowserPageSaves.saveAll()
      this.sessionTabsPublication.publishAll()
      return
    }
    // Derive host rows from the page registry's single announcement for every mutation, including quit/recovery.
    if (change === 'metadata') {
      this.clientBrowserPageSaves.saveList(worktreeId)
      this.clientHostedBrowserRows.publish(worktreeId)
    } else {
      this.clientHostedBrowserRows.publish(worktreeId)
      this.clientBrowserPageSaves.save(worktreeId)
      this.cancelBrowserMetadataChanges(worktreeId)
    }
    syncRuntimeBrowserTabsForWorktree({
      worktreeId,
      hasOffscreenBackend: Boolean(this.offscreenBrowserBackend),
      hasClientBrowserPages: getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId).length > 0,
      bridge: this.agentBrowserBridge,
      getSnapshot: (id) => this.mobileSessionTabsByWorktree.get(id),
      hydrate: (id, opts) => this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(id, opts),
      reconcile: (id, snapshot) => this.headlessBrowserTabs.reconcile(id, snapshot)
    })
    // Publish structural changes immediately and cancel superseded coalesced notices.
    this.sessionTabsPublication.cancelScheduled(worktreeId)
    this.sessionTabsPublication.publishNow(worktreeId)
  }
}
