import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import type {
  ClientHostedPageObservation,
  MobileSessionTabSubscription
} from '../../construction/runtime-identity-state'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import { tabListOfPty } from '../person/person-workspace-target'
import { CHAT_PANE_ADDRESS_PREFIX } from '../../../../shared/agent-session/view/structured-agent-session-projection'
export abstract class RuntimeMobileSessionTabSubscriptions extends RuntimeWorkspaceFileTargets {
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
        this.rendererGeneration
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
      const list = this.sessionTabListOf(clientNavigationId, frame.worktree)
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
              this.sessionTabListOf(subscription.clientNavigationId, worktree)) === list))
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

  /** The row a workspace's live snapshot marks active: undefined when none is published, null when
   *  it has no active row. Read straight from the published rows, so a click shows at once. */
  readActiveSessionTab(worktreeId: string): RuntimeMobileSessionSnapshotTab | null | undefined {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    return snapshot ? (snapshot.tabs.find((tab) => tab.isActive) ?? null) : undefined
  }

  /** Tells `listener` when a workspace's published rows or active row change. */
  onActiveSessionTabChanged(listener: (worktreeId: string) => void): () => void {
    return this.mobileSessionTabsByWorktree.onActiveTabChanged(listener)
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
}
