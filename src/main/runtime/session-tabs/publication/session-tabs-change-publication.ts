import {
  collectRuntimeSessionTabsFrames,
  SessionTabsInventoryFrameCoalescer,
  type SessionTabsFrameCacheInputs
} from './session-tabs-inventory-frame-coalescer'
import { createMobileSessionTabsDelivery } from './mobile-session-tabs-delivery'
import { RuntimeMobileSessionTabNotifications } from './mobile-session-tab-notifications'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeMobileSessionMarkdownTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { buildListedBrowserTabsByPageId } from '../../session-lifecycle/projection/headless-browser-tab-persisted-props'
import { readCreatedWorkspaceLaunch } from '../../../agent-launch/agent-launch-created-workspace'
import type { AgentSenderRevision } from '../../../../shared/orchestration/mailbox/agent-sender-associations'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import {
  tabListOfPty,
  toWireTabList,
  toWireWorkspaceId,
  windowOwns
} from '../person/person-workspace-target'

export abstract class OrcaRuntimeWithScheduleMobileSessionTabsChanged extends RuntimeMobileSessionTabNotifications {
  private readonly sessionTabsFrameCoalescer = new SessionTabsInventoryFrameCoalescer()

  protected abstract readSessionTabsFrameCacheInputs(): SessionTabsFrameCacheInputs

  protected scheduleMobileSessionTabsChanged(worktreeId: string): void {
    this.pendingMobileSessionTabsChangeSequenceByWorktree.set(
      worktreeId,
      ++this.mobileSessionTabsChangeSequence
    )
    this.mobileSessionTabsNotifyCoalescer.schedule(worktreeId)
  }

  protected cancelScheduledMobileSessionTabsChanged(worktreeId: string): void {
    this.mobileSessionTabsNotifyCoalescer.cancel(worktreeId)
    this.pendingMobileSessionTabsChangeSequenceByWorktree.delete(worktreeId)
  }

  protected flushScheduledMobileSessionTabsChanged(worktreeId: string): void {
    // Whichever deadline fires first delivers both changes and consumes the pending sequence.
    this.browserMetadataChanges.flush(worktreeId)
    const changeSequence = this.pendingMobileSessionTabsChangeSequenceByWorktree.get(worktreeId)
    if (changeSequence === undefined) {
      return
    }
    this.pendingMobileSessionTabsChangeSequenceByWorktree.delete(worktreeId)
    this.notifyMobileSessionTabsChangedNow(worktreeId, changeSequence)
  }

  protected notifyMobileSessionTabsChangedNow(worktreeId: string, changeSequence: number): void {
    if (this.mobileSessionTabListeners.size === 0) {
      return
    }
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return
    }
    // Browser events are workspace-scoped; navigation/churn must not broadcast every workspace.
    this.createMobileSessionTabsDelivery()(this.toMobileSessionTabsResult(snapshot), changeSequence)
  }

  protected notifyMobileSessionTabSnapshots(): void {
    if (this.mobileSessionTabListeners.size === 0) {
      return
    }
    const deliver = this.createMobileSessionTabsDelivery()
    const host = this.getMobileSessionProjectionHost()
    for (const snapshot of this.mobileSessionTabsByWorktree.values()) {
      deliver(
        this.toMobileSessionTabsResult(snapshot, host),
        ++this.mobileSessionTabsChangeSequence
      )
    }
  }

  /** Delivers frames of one tab list (the host's, or a teammate's own) to that list's listeners only.
   *  A teammate's own workspace is projected and given its senders as it is, then goes out as their
   *  Home (`toWireTabList`), to their devices alone. */
  protected createMobileSessionTabsDelivery(list: SessionTabListName = 'host') {
    return createMobileSessionTabsDelivery({
      senders: this.agentProjections.senders,
      listeners: (worktree, navigation, candidates) => {
        const wire = toWireTabList({ worktree })
        return this.selectMobileSessionTabsListeners(
          wire.list === 'host' ? worktree : wire.frame.worktree,
          navigation,
          candidates,
          wire.list === 'host' ? list : wire.list
        )
      },
      subscribed: (subscription) => this.mobileSessionTabListeners.has(subscription),
      project: (frame, navigation) => this.projectMobileSessionTabsForClient(frame, navigation),
      deliver: (subscription, frame, sequence, delivery) =>
        this.deliverMobileSessionTabsFrame(
          subscription,
          toWireTabList(frame).frame,
          sequence,
          delivery
        ),
      source: (worktree) =>
        this.mobileSessionTabsByWorktree.deliverySource(
          list === 'host' ? worktree : tabListOfPty({ worktreeId: worktree, holder: list })
        ),
      epoch: () => this.sessionTabsInventoryPublication.getAuthoritativeEpoch(),
      releaseHistory: () => this.releaseAgentSenderHistoryIfUnobserved()
    })
  }

  protected agentSenderGraphReply(base: AgentSenderRevision | undefined) {
    try {
      return this.agentProjections.senders.buildForGraph(base)
    } finally {
      this.releaseAgentSenderHistoryIfUnobserved()
    }
  }

  protected toMobileSessionTabsFrame(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    includeAgentSenders = true
  ): RuntimeMobileSessionTabsResult {
    const result = this.toMobileSessionTabsResult(snapshot)
    return includeAgentSenders ? this.withMobileSessionTabSenders(result) : result
  }

  protected withMobileSessionTabSenders(
    result: RuntimeMobileSessionTabsResult
  ): RuntimeMobileSessionTabsResult {
    try {
      return {
        ...result,
        agentSenderAssociations: this.agentProjections.senders.buildForFrame(result.worktree)
      }
    } finally {
      this.releaseAgentSenderHistoryIfUnobserved()
    }
  }

  protected async collectMobileSessionTabsFrames(
    readSnapshots: () => Iterable<RuntimeMobileSessionTabsSnapshot>,
    includeAgentSenders = true,
    clientNavigationId?: string,
    options?: { signal?: AbortSignal; redoOnChange?: boolean; coalesce?: boolean }
  ) {
    return await collectRuntimeSessionTabsFrames(
      this.sessionTabsFrameCoalescer,
      {
        runtime: this,
        readGraphStatus: () => this.graphStatus,
        readAuthoritativeWindowId: () => this.authoritativeWindowId,
        readRendererGeneration: () => this.graphAuthority.rendererGeneration,
        readStore: () => this.store,
        tabs: this.tabs,
        leaves: this.leaves,
        ptysById: this.ptysById,
        readPtyAvailability: (ptyId) => this.ptyController?.getPtyAvailability?.(ptyId) ?? null,
        mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
        readChangeSequence: () => this.mobileSessionTabsChangeSequence,
        acceptedRendererMobileSnapshotByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
        getAgentProviderSessionRowsForPaneFn: this.getAgentProviderSessionRowsForPaneFn,
        getAgentProviderSessionSnapshotFn: this.getAgentProviderSessionSnapshotFn,
        publicPaneStatusFn: this.publicPaneStatusFn,
        frameCacheInputs: this.readSessionTabsFrameCacheInputs(),
        getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
        getUnpersistedTrackedTitleForPty: (ptyId) => this.terminalTitles.unpersisted(ptyId),
        getPtyTitleDisplayClear: (ptyId) => this.terminalTitles.displayClear(ptyId),
        readPaneAgentIdentity: (paneKey) => this.readPaneAgentIdentity(paneKey),
        getListedBrowserTabsByPageId: (w) => this.getListedBrowserTabsByPageId(w),
        getMobileSessionProjectionHost: () => this.getMobileSessionProjectionHost(),
        toMobileSessionTabsResult: (s, h) => this.toMobileSessionTabsResult(s, h),
        senders: this.agentProjections.senders,
        projectSessionTabsCensus: (f, n, a) => this.clientTabLists.projectCensus(f, n, a),
        releaseAgentSenderHistoryIfUnobserved: () => this.releaseAgentSenderHistoryIfUnobserved()
      },
      readSnapshots,
      includeAgentSenders,
      clientNavigationId,
      options
    )
  }

  protected async getMobileSessionTabsForWorktree(
    worktreeId: string,
    clientNavigationId?: string,
    options?: { includeInitialSurfaceLaunch?: true; includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult> {
    const consume = (): RuntimeMobileSessionTabsResult => {
      const own = this.clientTabLists.ownFrame(
        worktreeId,
        clientNavigationId,
        options?.includeAgentSenders,
        true
      )
      if (own) {
        return own
      }
      // A new subscriber's initial frame already includes the latest browser metadata.
      this.browserMetadataChanges.flush(worktreeId)
      const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
      const baseResult = snapshot
        ? this.toMobileSessionTabsFrame(snapshot, options?.includeAgentSenders)
        : (() => {
            // A windowless desktop has no publisher coming, so its hydrated absence is the answer.
            const publishedEpoch =
              this.sessionTabsInventoryPublication.getAuthoritativeEpoch() ??
              (this.authoritativeWindowId === null ? this.rendererGraphEpoch : null)
            if (publishedEpoch === null) {
              this.notifyEmptyWorktreeOnPublication(worktreeId)
            }
            return this.emptyMobileSessionTabsResult(
              worktreeId,
              publishedEpoch,
              options?.includeAgentSenders
            )
          })()
      const result = this.projectMobileSessionTabsForClient(baseResult, clientNavigationId)
      const launch = options?.includeInitialSurfaceLaunch
        ? readCreatedWorkspaceLaunch(this, worktreeId)
        : undefined
      return launch ? { ...result, initialSurfaceLaunch: launch } : result
    }
    return options?.includeAgentSenders !== false
      ? this.agentProjections.senders.withPreparedPublication(consume)
      : consume()
  }

  // Only unpublished graphs mean ask later; published graphs without an entry are empty, allowing the first terminal create.
  protected emptyMobileSessionTabsResult(
    worktreeId: string,
    publishedEpoch: number | null,
    includeAgentSenders = true
  ): RuntimeMobileSessionTabsResult {
    const result: RuntimeMobileSessionTabsResult = {
      worktree: worktreeId,
      publicationEpoch:
        publishedEpoch === null
          ? UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH
          : `empty:${publishedEpoch}`,
      snapshotVersion: 0,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: []
    }
    return includeAgentSenders ? this.withMobileSessionTabSenders(result) : result
  }

  // Empty workspaces get no normal publication notice; explicitly settle clients previously told ask later.
  protected notifyEmptyWorktreeOnPublication(worktreeId: string): void {
    if (this.worktreesAwaitingSessionTabsPublication.has(worktreeId)) {
      return
    }
    this.worktreesAwaitingSessionTabsPublication.add(worktreeId)
    const stopWaiting = this.sessionTabsInventoryPublication.onPublished(() => {
      stopWaiting()
      this.worktreesAwaitingSessionTabsPublication.delete(worktreeId)
      const publishedEpoch = this.sessionTabsInventoryPublication.getAuthoritativeEpoch()
      if (
        publishedEpoch === null ||
        [...this.mobileSessionTabsByWorktree.keys()].some((id) => worktreeIdsEqual(id, worktreeId))
      ) {
        return
      }
      const result = this.emptyMobileSessionTabsResult(worktreeId, publishedEpoch, false)
      this.createMobileSessionTabsDelivery()(result, ++this.mobileSessionTabsChangeSequence)
    })
  }

  protected emitMobileSessionTabsSnapshotToClient(
    projected: RuntimeMobileSessionTabsResult,
    clientNavigationId: string,
    follow = false,
    // The client's own list in this workspace: a teammate's in their Home, else the host's.
    deliver = this.createMobileSessionTabsDelivery(
      this.sessionTabListOwners.listNameOf(clientNavigationId, projected.worktree)
    )
  ): void {
    deliver(
      follow ? { ...projected, navigationIntent: 'follow' } : projected,
      ++this.mobileSessionTabsChangeSequence,
      clientNavigationId
    )
  }

  protected async resolveMobileMarkdownWorktreeId(
    worktreeSelector: string,
    tabId: string
  ): Promise<string> {
    const worktreeId =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const tab = snapshot?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionMarkdownTab =>
        candidate.type === 'markdown' && candidate.id === tabId
    )
    if (!tab) {
      throw new Error('tab_not_found')
    }
    return worktreeId
  }

  /** Every browser tab clients see: running pages and saved tabs whose page starts on first consume. */
  protected getListedBrowserTabsByPageId(
    list: string,
    readEngineTabs?: Parameters<typeof buildListedBrowserTabsByPageId>[0]['readEngineTabs']
  ): Map<string, BrowserTabInfo> {
    // A teammate's own workspace's pages run in its Home and are listed under it, after no engine tab.
    const worktreeId = toWireWorkspaceId(list)
    return buildListedBrowserTabsByPageId({
      worktreeId,
      includeEngineTabs: windowOwns(list),
      liveTabs: this.agentBrowserBridge?.tabList?.(worktreeId).tabs ?? [],
      clientPages: getRuntimeBrowserPageRegistry(this).everyPage(list),
      unstartedTabs: this.serveBrowserTabs.listUnstarted(worktreeId),
      readEngineTabs
    })
  }
}
