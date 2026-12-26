import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { CHAT_PANE_ADDRESS_PREFIX } from '#shared/agent-session/view/structured-agent-session-projection'
import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { WindowGraphAuthority } from '../../session-graph/window-graph-authority'
import type { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import type { MobileSessionTabSubscription } from '../../construction/mobile-session-tab-subscription'

export type MobileSessionTabListenersHost = {
  readonly reconciliation: Pick<
    ClientHostedPageReconciliationWindow,
    'observe' | 'forgetObservation'
  >
  readonly graph: WindowGraphAuthority
  statusReplicas(): Pick<ReturnType<typeof windowStatusReplicaPool>, 'awaitingSnapshot'>
  /** Delivers coalesced changes now, so they fall on the right side of a listener's arrival or end. */
  flushPendingChanges(): void
  listNameOf(clientNavigationId: string | undefined, worktreeId: string): SessionTabListName
  listenerRemoved(): void
  lastListenerRemoved(): void
}

/** Who listens to this host's tab lists, and which of them a frame or status change concerns. */
export class MobileSessionTabListeners {
  private readonly subscriptions = new Set<MobileSessionTabSubscription>()

  constructor(private readonly host: MobileSessionTabListenersHost) {}

  get size(): number {
    return this.subscriptions.size
  }

  has(subscription: MobileSessionTabSubscription): boolean {
    return this.subscriptions.has(subscription)
  }

  [Symbol.iterator](): IterableIterator<MobileSessionTabSubscription> {
    return this.subscriptions.values()
  }

  subscribe(
    listener: MobileSessionTabSubscription['listener'],
    clientNavigationId?: string,
    clientKind?: 'mobile' | 'runtime',
    options?: Pick<
      MobileSessionTabSubscription,
      'observation' | 'acceptsWorktree' | 'list' | 'scope' | 'readsChatStatus'
    >
  ): () => void {
    // Drain coalesced notifications before subscribing: the initial snapshot already includes them.
    this.host.flushPendingChanges()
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
    this.subscriptions.add(subscription)
    return () => {
      // Flush before removal so this listener receives the latest settled state.
      this.host.flushPendingChanges()
      const removed = this.subscriptions.delete(subscription)
      this.host.reconciliation.forgetObservation(clientNavigationId, subscription)
      if (removed) {
        this.host.listenerRemoved()
      }
      if (this.subscriptions.size === 0) {
        this.host.lastListenerRemoved()
      }
    }
  }

  deliver(
    subscription: MobileSessionTabSubscription,
    frame: RuntimeMobileSessionTabsResult,
    sequence: number,
    delivery?: 'reconciliation'
  ): void {
    // A new graph epoch cannot send a status-less phone frame before its seed snapshot.
    if (subscription.clientKind === 'mobile' && this.awaitsWindowStatuses(frame.worktree)) {
      return
    }
    subscription.listener(frame, sequence, delivery)
    if (subscription.observation === 'caller' || !this.subscriptions.has(subscription)) {
      return
    }
    this.host.reconciliation.observe([frame], subscription.clientNavigationId, subscription)
  }

  private awaitsWindowStatuses(worktreeId: string): boolean {
    const { graph } = this.host
    return (
      graph.status !== 'unavailable' &&
      this.host
        .statusReplicas()
        .awaitingSnapshot(worktreeId, graph.windowId, graph.rendererGeneration)
    )
  }

  /** Listeners of one workspace's tab list: a device's own list (`tabOwnerOf`), or the list a watcher
   *  named. A frame of the host's list never reaches a teammate's device whose own list is there. */
  select(
    worktree?: string,
    clientNavigationId?: string,
    candidates: Iterable<MobileSessionTabSubscription> = this.subscriptions,
    list: SessionTabListName = 'host'
  ): MobileSessionTabSubscription[] {
    const selected: MobileSessionTabSubscription[] = []
    for (const subscription of candidates) {
      if (
        this.subscriptions.has(subscription) &&
        (clientNavigationId === undefined ||
          subscription.clientNavigationId === clientNavigationId) &&
        (worktree === undefined ||
          (subscription.acceptsWorktree?.(worktree) !== false &&
            (subscription.list ??
              this.host.listNameOf(subscription.clientNavigationId, worktree)) === list))
      ) {
        selected.push(subscription)
      }
    }
    return selected
  }

  /** Whether a pane's hook status reaches any listener: non-mobile inventory streams strip chatStatus and chat-scoped streams skip terminals. */
  hearPaneStatus(paneKey: string): boolean {
    return paneKey.startsWith(CHAT_PANE_ADDRESS_PREFIX)
      ? this.hearChatStatus()
      : this.hearTerminalStatus()
  }

  private hearChatStatus(): boolean {
    for (const { readsChatStatus } of this.subscriptions) {
      if (readsChatStatus !== false) {
        return true
      }
    }
    return false
  }

  hearTerminalStatus(): boolean {
    for (const { scope } of this.subscriptions) {
      if (scope !== 'agent-sessions') {
        return true
      }
    }
    return false
  }
}
