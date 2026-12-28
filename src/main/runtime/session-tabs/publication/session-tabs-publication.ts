import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import { createMobileSessionTabsNotifyCoalescer } from '../../session-lifecycle/publication/mobile-session-tabs-notify-coalescer'
import type { SessionTabsInventoryPublication } from '../inventory/session-tabs-inventory-publication'
import { tabListOfPty, toWireTabList } from '../person/person-workspace-target'
import type { AgentSenderFrames } from './agent-sender-frames'
import {
  emitAbsorbedAliasReplacements,
  emitMobileSessionTabSnapshotsForWorktrees
} from '../restoration/mobile-session-structured-alias-merge'
import { emptySessionTabsFrame } from './empty-session-tabs-frame'
import type { MobileSessionSnapshotsByWorktree } from './mobile-session-snapshots-by-worktree'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import { createMobileSessionTabsDelivery } from './mobile-session-tabs-delivery'

export type SessionTabsDelivery = ReturnType<typeof createMobileSessionTabsDelivery>

export type SessionTabsPublicationHost = {
  readonly listeners: MobileSessionTabListeners
  readonly snapshots: MobileSessionSnapshotsByWorktree
  readonly inventory: SessionTabsInventoryPublication
  readonly senderFrames: AgentSenderFrames
  readonly rows: {
    captureProjection(): RuntimeMobileSessionProjectionHost
    toResult(
      snapshot: RuntimeMobileSessionTabsSnapshot,
      projection?: RuntimeMobileSessionProjectionHost
    ): RuntimeMobileSessionTabsResult
    projectForClient(
      frame: RuntimeMobileSessionTabsResult,
      clientNavigationId?: string
    ): RuntimeMobileSessionTabsResult
  }
  listNameOf(clientNavigationId: string, worktreeId: string): SessionTabListName
  flushBrowserMetadata(worktreeId: string): void
  notifyWorkspaceRemoved(worktreeId: string): void
}

/** Sends changed tab lists to their listeners, each frame numbered, status churn coalesced per workspace. */
export class SessionTabsPublication {
  private sequence = 0
  private readonly pendingSequences = new Map<string, number>()
  // Placeholder replies owe a real snapshot after graph publication.
  private readonly worktreesAwaitingInventory = new Set<string>()
  private readonly coalescer = createMobileSessionTabsNotifyCoalescer((worktreeId) =>
    this.publishPending(worktreeId)
  )

  private readonly publishedListeners = new Set<(worktreeIds: Iterable<string>) => void>()

  constructor(private readonly host: SessionTabsPublicationHost) {}

  /** Hears which workspaces were published, whether or not anyone listened to their tab lists. */
  onPublished(listener: (worktreeIds: Iterable<string>) => void): () => void {
    this.publishedListeners.add(listener)
    return () => this.publishedListeners.delete(listener)
  }

  private published(worktreeIds: Iterable<string>): void {
    // Why: callers pass Map key iterators, which only the first listener could walk.
    const ids = [...worktreeIds]
    for (const listener of this.publishedListeners) {
      listener(ids)
    }
  }

  get currentSequence(): number {
    return this.sequence
  }

  nextSequence(): number {
    return ++this.sequence
  }

  schedule(worktreeId: string): void {
    this.pendingSequences.set(worktreeId, this.nextSequence())
    this.coalescer.schedule(worktreeId)
  }

  cancelScheduled(worktreeId: string): void {
    this.coalescer.cancel(worktreeId)
    this.pendingSequences.delete(worktreeId)
  }

  flushAllScheduled(): void {
    this.coalescer.flushAll()
  }

  private publishPending(worktreeId: string): void {
    // Whichever deadline fires first delivers both changes and consumes the pending sequence.
    this.host.flushBrowserMetadata(worktreeId)
    const changeSequence = this.pendingSequences.get(worktreeId)
    if (changeSequence === undefined) {
      return
    }
    this.pendingSequences.delete(worktreeId)
    this.publishNow(worktreeId, changeSequence)
  }

  publishNow(worktreeId: string, changeSequence = this.nextSequence()): void {
    const snapshot = this.host.listeners.size > 0 ? this.host.snapshots.get(worktreeId) : undefined
    if (snapshot) {
      // Browser events are workspace-scoped; navigation/churn must not broadcast every workspace.
      void this.createDelivery()(this.host.rows.toResult(snapshot), changeSequence)
    }
    this.published([worktreeId])
  }

  publishAll(): void {
    const { listeners, snapshots, rows } = this.host
    if (listeners.size > 0) {
      const deliver = this.createDelivery()
      const projection = rows.captureProjection()
      for (const snapshot of snapshots.values()) {
        void deliver(rows.toResult(snapshot, projection), this.nextSequence())
      }
    }
    this.published(snapshots.keys())
  }

  publishWorktrees(
    worktreeIds: Iterable<string>,
    delivery?: 'reconciliation',
    desktopChatOnly = false
  ): void {
    const { listeners, snapshots, rows } = this.host
    emitMobileSessionTabSnapshotsForWorktrees(
      worktreeIds,
      {
        hasListeners: () => listeners.size > 0,
        selectListeners: (id) => listeners.select(id),
        getSnapshot: (id) => snapshots.get(id),
        toResult: (snapshot) =>
          rows.toResult(
            desktopChatOnly
              ? { ...snapshot, tabs: snapshot.tabs.filter((tab) => tab.type === 'agent-session') }
              : snapshot
          ),
        nextSequence: () => this.nextSequence(),
        createDelivery: () => this.createDelivery()
      },
      delivery,
      desktopChatOnly ? (s) => s.scope === 'agent-sessions' && s.clientKind !== 'mobile' : undefined
    )
    // Version-only desktop chat repairs do not change runtime tab membership.
    if (delivery !== 'reconciliation' || !desktopChatOnly) {
      this.published(worktreeIds)
    }
  }

  /** Republishes each workspace that took over rows saved under another spelling, then retires that one. */
  publishAbsorbedAliases(
    absorbedAliases: ReadonlyMap<string, readonly string[]>,
    changedWorktrees: Set<string>
  ): void {
    const { listeners, snapshots, rows } = this.host
    emitAbsorbedAliasReplacements(absorbedAliases, changedWorktrees, {
      getSnapshot: (id) => snapshots.get(id),
      hasInterestedListeners: (id) => listeners.select(id).length > 0,
      hasSnapshot: (id) => snapshots.has(id),
      cancelScheduled: (id) => this.cancelScheduled(id),
      createDelivery: () => {
        const deliver = this.createDelivery()
        return (snapshot) =>
          deliver(
            rows.toResult(snapshot),
            this.nextSequence(),
            undefined,
            undefined,
            'reconciliation'
          )
      },
      notifyRemoved: (id) => this.host.notifyWorkspaceRemoved(id)
    })
    this.published(absorbedAliases.keys())
  }

  sendToClient(
    projected: RuntimeMobileSessionTabsResult,
    clientNavigationId: string,
    follow = false,
    // The client's own list in this workspace: a teammate's in their Home, else the host's.
    deliver = this.createDelivery(this.host.listNameOf(clientNavigationId, projected.worktree))
  ): void {
    deliver(
      follow ? { ...projected, navigationIntent: 'follow' } : projected,
      this.nextSequence(),
      clientNavigationId
    )
  }

  // Empty workspaces get no normal publication notice; explicitly settle clients previously told ask later.
  publishEmptyOnceListed(worktreeId: string): void {
    const { inventory, snapshots } = this.host
    if (this.worktreesAwaitingInventory.has(worktreeId)) {
      return
    }
    this.worktreesAwaitingInventory.add(worktreeId)
    const stopWaiting = inventory.onPublished(() => {
      stopWaiting()
      this.worktreesAwaitingInventory.delete(worktreeId)
      const publishedEpoch = inventory.getAuthoritativeEpoch()
      if (
        publishedEpoch === null ||
        [...snapshots.keys()].some((id) => worktreeIdsEqual(id, worktreeId))
      ) {
        return
      }
      this.createDelivery()(emptySessionTabsFrame(worktreeId, publishedEpoch), this.nextSequence())
    })
  }

  /** Delivers frames of one tab list (the host's, or a teammate's own) to that list's listeners only.
   *  A teammate's own workspace is projected and given its senders as it is, then goes out as their
   *  Home (`toWireTabList`), to their devices alone. */
  createDelivery(list: SessionTabListName = 'host'): SessionTabsDelivery {
    const { listeners, snapshots, inventory, senderFrames, rows } = this.host
    return createMobileSessionTabsDelivery({
      senders: senderFrames.senders,
      listeners: (worktree, navigation, candidates) => {
        const wire = toWireTabList({ worktree })
        return listeners.select(
          wire.list === 'host' ? worktree : wire.frame.worktree,
          navigation,
          candidates,
          wire.list === 'host' ? list : wire.list
        )
      },
      subscribed: (subscription) => listeners.has(subscription),
      project: (frame, navigation) => rows.projectForClient(frame, navigation),
      deliver: (subscription, frame, sequence, delivery) =>
        listeners.deliver(subscription, toWireTabList(frame).frame, sequence, delivery),
      source: (worktree) =>
        snapshots.deliverySource(
          list === 'host' ? worktree : tabListOfPty({ worktreeId: worktree, holder: list })
        ),
      epoch: () => inventory.getAuthoritativeEpoch(),
      releaseHistory: () => senderFrames.releaseHistoryIfUnobserved()
    })
  }
}
