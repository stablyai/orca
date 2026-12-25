import { tabListOfPty, toWireTabList } from '../person/person-workspace-target'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import type {
  ClientHostedPageObservation,
  MobileSessionTabSubscription
} from '../../construction/runtime-identity-state'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import { MobileMarkdownTabs } from '../../files/paths/runtime-markdown-tab-operations'
import { RuntimeHeadlessTabProperties } from '../layout/headless-tab-properties'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from '../../terminal/launch/terminal-workspace-scope'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged } from './session-tabs-change-publication'
import { HostedPageListDelivery } from './hosted-page-list-delivery'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import { CHAT_PANE_ADDRESS_PREFIX } from '../../../../shared/agent-session/view/structured-agent-session-projection'

export abstract class RuntimeMobileSessionTabSubscriptions extends RuntimeHeadlessTabProperties {
  protected abstract floatingWorkspaceToResolvedWorktree(
    ...args: Parameters<
      OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['floatingWorkspaceToResolvedWorktree']
    >
  ): ReturnType<
    OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['floatingWorkspaceToResolvedWorktree']
  >

  protected abstract resolveFloatingWorkspacePath(
    ...args: Parameters<
      OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveFloatingWorkspacePath']
    >
  ): ReturnType<
    OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveFloatingWorkspacePath']
  >

  protected abstract resolveMobileMarkdownWorktreeId(
    ...args: Parameters<
      OrcaRuntimeWithScheduleMobileSessionTabsChanged['resolveMobileMarkdownWorktreeId']
    >
  ): ReturnType<OrcaRuntimeWithScheduleMobileSessionTabsChanged['resolveMobileMarkdownWorktreeId']>

  protected readonly runtimeFileTargets = new RuntimeWorkspaceFileTargets({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    resolveFolderScope: (selector, options) =>
      this.workspaceSelection.folderLaunchScope(selector, options),
    folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
    resolveFloatingPath: () => this.resolveFloatingWorkspacePath(),
    floatingToWorktree: (path) => this.floatingWorkspaceToResolvedWorktree(path),
    resolveGitWorktree: (selector, scopedReads) =>
      this.resolveGitWorktreeSelector(selector, undefined, scopedReads),
    peekListedWorktrees: (worktreeId) => {
      const snapshot = this.worktreeCatalog.isFresh() ? this.resolvedWorktrees.peek() : null
      return snapshot
        ? (this.resolvedWorktrees.matchById(snapshot.worktrees, worktreeId) ?? undefined)
        : undefined
    }
  })

  readonly mobileMarkdownTabs = new MobileMarkdownTabs({
    resolveWorktreeId: (selector, tabId) => this.resolveMobileMarkdownWorktreeId(selector, tabId),
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    disk: {
      requireStore: () => this.requireStore(),
      getWorkspaceSessionForWorktree: (worktreeId) =>
        this.getWorkspaceSessionForWorktree(worktreeId),
      resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
      callEnvironment: (environmentId, method, params, expectedPairingRevision) =>
        this.callOrchestrationWorkerServer(
          environmentId,
          method,
          params,
          undefined,
          undefined,
          expectedPairingRevision === undefined
            ? undefined
            : { expectedEnvironmentPairingRevision: expectedPairingRevision }
        ),
      environmentPairingRevision: async (environmentId) =>
        (await this.resolveOrchestrationWorkerServer(environmentId)).pairingRevision
    }
  })

  readonly hostedPageLists = new HostedPageListDelivery({
    reconciliation: this.clientHostedPageReconciliation,
    selectListeners: (...args) => this.selectMobileSessionTabsListeners(...args),
    listOf: (deviceId, worktree) => this.sessionTabListOwners.listNameOf(deviceId, worktree),
    createDelivery: (list) => this.createMobileSessionTabsDelivery(list),
    readTabs: (...args) => this.getMobileSessionTabsForWorktree(...args),
    nextSequence: () => ++this.mobileSessionTabsChangeSequence
  })

  protected resolveRuntimeGitTarget(
    worktreeSelector: string
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveGitTarget']> {
    return this.runtimeFileTargets.resolveGitTarget(worktreeSelector)
  }

  resolveRuntimeFileTarget(
    worktreeSelector: string
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']> {
    return this.runtimeFileTargets.resolveFileTarget(worktreeSelector)
  }

  resolveRuntimeWorkspacePath(workspaceId: string): Promise<string> {
    return this.runtimeFileTargets.resolveWorkspacePath(workspaceId)
  }

  createRuntimeWorkspacePathResolver(): (workspaceId: string) => Promise<string | null> {
    return this.runtimeFileTargets.createWorkspacePathResolver()
  }

  onMobileSessionTabsChanged(
    listener: MobileSessionTabSubscription['listener'],
    clientNavigationId?: string,
    clientKind?: 'mobile' | 'runtime',
    options?: Pick<
      MobileSessionTabSubscription,
      'observation' | 'acceptsWorktree' | 'list' | 'scope' | 'readsChatStatus'
    >
  ): () => void {
    // Drain coalesced notifications before subscribing: the initial snapshot already includes them.
    this.mobileSessionTabsNotifyCoalescer.flushAll()
    const subscription = {
      listener,
      clientNavigationId,
      clientKind,
      observation: options?.observation,
      acceptsWorktree: options?.acceptsWorktree,
      list: options?.list,
      scope: options?.scope,
      readsChatStatus: options?.readsChatStatus
    }
    this.mobileSessionTabListeners.add(subscription)
    return () => {
      // Flush before removal so this listener receives the latest settled state.
      this.mobileSessionTabsNotifyCoalescer.flushAll()
      const removed = this.mobileSessionTabListeners.delete(subscription)
      this.clientHostedPageReconciliation.forgetObservation(clientNavigationId, subscription)
      if (removed) {
        this.releaseAgentSenderHistoryIfUnobserved()
      }
      if (this.mobileSessionTabListeners.size === 0) {
        this.mobileSessionTabsAgentStatusHeartbeat.cancelPending()
      }
    }
  }

  protected deliverMobileSessionTabsFrame(
    subscription: MobileSessionTabSubscription,
    frame: RuntimeMobileSessionTabsResult,
    sequence: number,
    delivery?: 'reconciliation'
  ): void {
    // A new graph epoch cannot send a status-less phone frame before its seed snapshot.
    if (
      subscription.clientKind === 'mobile' &&
      this.graphStatus !== 'unavailable' &&
      windowStatusReplicaPool(this).awaitingSnapshot(
        frame.worktree,
        this.authoritativeWindowId,
        this.graphAuthority.rendererGeneration
      )
    ) {
      return
    }
    subscription.listener(frame, sequence, delivery)
    if (
      subscription.observation === 'caller' ||
      !this.mobileSessionTabListeners.has(subscription)
    ) {
      return
    }
    this.clientHostedPageReconciliation.observe(
      [frame],
      subscription.clientNavigationId,
      subscription
    )
  }

  observeClientHostedPageSnapshots(
    frames: readonly RuntimeMobileSessionTabsResult[],
    clientNavigationId?: string,
    observer?: ClientHostedPageObservation
  ): void {
    // A device read its own workspace as the Home; its pages are observed where the host keeps them.
    const kept = frames.map((frame) => {
      const list = this.sessionTabListOwners.listNameOf(clientNavigationId, frame.worktree)
      return list === 'host'
        ? frame
        : { ...frame, worktree: tabListOfPty({ worktreeId: frame.worktree, holder: list }) }
    })
    this.clientHostedPageReconciliation.observe(kept, clientNavigationId, observer)
  }

  forgetClientHostedPageObservation(
    clientNavigationId: string | undefined,
    observer: ClientHostedPageObservation
  ): void {
    this.clientHostedPageReconciliation.forgetObservation(clientNavigationId, observer)
  }

  /** Listeners of one workspace's tab list: a device's own list (`tabOwnerOf`), or the list a watcher
   *  named. A frame of the host's list never reaches a teammate's device whose own list is there. */
  protected selectMobileSessionTabsListeners(
    worktree?: string,
    clientNavigationId?: string,
    candidates: Iterable<MobileSessionTabSubscription> = this.mobileSessionTabListeners,
    list: SessionTabListName = 'host'
  ): MobileSessionTabSubscription[] {
    const selected: MobileSessionTabSubscription[] = []
    for (const subscription of candidates) {
      if (
        this.mobileSessionTabListeners.has(subscription) &&
        (clientNavigationId === undefined ||
          subscription.clientNavigationId === clientNavigationId) &&
        (worktree === undefined ||
          (subscription.acceptsWorktree?.(worktree) !== false &&
            (subscription.list ??
              this.sessionTabListOwners.listNameOf(subscription.clientNavigationId, worktree)) ===
              list))
      ) {
        selected.push(subscription)
      }
    }
    return selected
  }

  /** Whether a pane's hook status reaches any listener: non-mobile inventory streams strip chatStatus and chat-scoped streams skip terminals. */
  protected hasPaneStatusListeners(paneKey: string): boolean {
    return paneKey.startsWith(CHAT_PANE_ADDRESS_PREFIX)
      ? this.hasChatStatusListeners()
      : this.hasTerminalStatusListeners()
  }

  protected hasChatStatusListeners(): boolean {
    for (const { readsChatStatus } of this.mobileSessionTabListeners) {
      if (readsChatStatus !== false) {
        return true
      }
    }
    return false
  }

  protected hasTerminalStatusListeners(): boolean {
    for (const { scope } of this.mobileSessionTabListeners) {
      if (scope !== 'agent-sessions') {
        return true
      }
    }
    return false
  }

  protected hasAgentSenderListeners(): boolean {
    // The window applying graph replies reads senders too; releasing after each reply rebuilt history cold every time.
    if (
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.graphStatus !== 'unavailable'
    ) {
      return true
    }
    return this.mobileSessionTabListeners.size > 0
  }

  protected releaseAgentSenderHistoryIfUnobserved(): void {
    if (!this.hasAgentSenderListeners()) {
      this.agentProjections.senders.releaseDerivedHistory()
    }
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

  /** Republish only worktrees whose sender scope differs from the one their last frame carried. */
  async refreshAgentSenderAssociations(): Promise<void> {
    const listeners = this.selectMobileSessionTabsListeners()
    if (listeners.length === 0) {
      return
    }
    await this.agentProjections.senders.withPreparedPublication(() => {
      const changed = this.agentProjections.senders.changedScopes(
        this.mobileSessionTabsByWorktree.keys()
      )
      for (const worktreeId of changed) {
        // A teammate's own workspace is listened to as their Home, by their devices.
        const wire = toWireTabList({ worktree: worktreeId })
        const heard = this.selectMobileSessionTabsListeners(
          wire.frame.worktree,
          undefined,
          listeners,
          wire.list
        )
        if (heard.length > 0) {
          // Sender scope is carried by the host's snapshot frames alone.
          this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
        }
      }
    })
  }
}
