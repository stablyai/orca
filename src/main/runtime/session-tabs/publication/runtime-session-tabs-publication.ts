import {
  collectRuntimeSessionTabsFrames,
  SessionTabsInventoryFrameCoalescer,
  type SessionTabsFrameCacheInputs
} from './session-tabs-inventory-frame-coalescer'
import type { ClientHostedPageObservation } from '../../construction/runtime-identity-state'
import type { MobileSessionTabSubscription } from '../../construction/mobile-session-tab-subscription'
import { AgentSenderFrames } from './agent-sender-frames'
import { HostedPageListDelivery } from './hosted-page-list-delivery'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import { SessionTabsPublication } from './session-tabs-publication'
import { RuntimeMobileSessionTabNotifications } from './mobile-session-tab-notifications'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { buildListedBrowserTabsByPageId } from '../../session-lifecycle/projection/headless-browser-tab-persisted-props'
import { readCreatedWorkspaceLaunch } from '../../../agent-launch/agent-launch-created-workspace'
import { toWireWorkspaceId, windowOwns } from '../person/person-workspace-target'

export abstract class RuntimeSessionTabsPublication extends RuntimeMobileSessionTabNotifications {
  private readonly sessionTabsFrameCoalescer = new SessionTabsInventoryFrameCoalescer()

  protected abstract readSessionTabsFrameCacheInputs(): SessionTabsFrameCacheInputs

  protected readonly agentSenderFrames = new AgentSenderFrames({
    senders: this.agentProjections.senders,
    listeners: this.mobileSessionTabListeners,
    windowReadsSenders: () =>
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.graphStatus !== 'unavailable',
    listedWorktreeIds: () => this.mobileSessionTabsByWorktree.keys(),
    touchHostTabList: (worktreeId) =>
      this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
  })

  protected readonly sessionTabsPublication = new SessionTabsPublication({
    listeners: this.mobileSessionTabListeners,
    snapshots: this.mobileSessionTabsByWorktree,
    inventory: this.sessionTabsInventoryPublication,
    senderFrames: this.agentSenderFrames,
    rows: {
      captureProjection: () => this.getMobileSessionProjectionHost(),
      toResult: (snapshot, projection) => this.toMobileSessionTabsResult(snapshot, projection),
      projectForClient: (...frame) => this.projectMobileSessionTabsForClient(...frame)
    },
    listNameOf: (...client) => this.sessionTabListOwners.listNameOf(...client),
    flushBrowserMetadata: (worktreeId) => this.browserMetadataChanges.flush(worktreeId),
    notifyWorkspaceRemoved: (worktreeId) => this.notifyMobileSessionTabsRemoved(worktreeId)
  })

  readonly hostedPageLists = new HostedPageListDelivery({
    reconciliation: this.clientHostedPageReconciliation,
    listeners: this.mobileSessionTabListeners,
    publication: this.sessionTabsPublication,
    listOf: (...client) => this.sessionTabListOwners.listNameOf(...client),
    readTabs: (...args) => this.getMobileSessionTabsForWorktree(...args)
  })

  onMobileSessionTabsChanged(
    ...subscription: Parameters<MobileSessionTabListeners['subscribe']>
  ): () => void {
    return this.mobileSessionTabListeners.subscribe(...subscription)
  }

  observeClientHostedPageSnapshots(
    ...observed: Parameters<HostedPageListDelivery['observe']>
  ): void {
    this.hostedPageLists.observe(...observed)
  }

  forgetClientHostedPageObservation(
    clientNavigationId: string | undefined,
    observer: ClientHostedPageObservation
  ): void {
    this.clientHostedPageReconciliation.forgetObservation(clientNavigationId, observer)
  }

  forgetClientNavigationState(clientNavigationId: string): void {
    this.clientSessionTabSelections.forgetClient(clientNavigationId)
    this.clientHostedPageReconciliation.forgetClient(clientNavigationId)
  }

  getMobileSessionTabsContentRevision(
    worktreeId: string,
    publicationEpoch: string,
    snapshotVersion: number,
    scope?: MobileSessionTabSubscription['scope']
  ): number | undefined {
    return this.mobileSessionTabsByWorktree.contentRevisionForSnapshot(
      worktreeId,
      publicationEpoch,
      snapshotVersion,
      scope
    )
  }

  /** The RPC server owns the pairing key clients authenticate this host by. */
  setAgentSenderPeerKey(read: () => string | null): void {
    this.agentProjections.setPeerKey(read)
  }

  refreshAgentSenderAssociations(): Promise<void> {
    return this.agentSenderFrames.refreshAssociations()
  }

  protected toMobileSessionTabsFrame(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    includeAgentSenders = true
  ): RuntimeMobileSessionTabsResult {
    const result = this.toMobileSessionTabsResult(snapshot)
    return includeAgentSenders ? this.agentSenderFrames.withSenders(result) : result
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
        readChangeSequence: () => this.sessionTabsPublication.currentSequence,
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
        releaseAgentSenderHistoryIfUnobserved: () =>
          this.agentSenderFrames.releaseHistoryIfUnobserved()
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
              this.sessionTabsPublication.publishEmptyOnceListed(worktreeId)
            }
            return this.agentSenderFrames.emptyFrame(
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
