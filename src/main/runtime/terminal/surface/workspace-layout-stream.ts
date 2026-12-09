// Reproject changed Store partitions (only the workspaces a write reported, when it did) only while subscribed; overlay live titles without reloading, rechecking only the workspaces that show a changed pane.
// Main-owned layouts emit one records frame per operation, coalescing unscoped writes per task; window-owned layouts emit whole workspaces.

import { randomUUID } from 'node:crypto'
import { afterRequestWrites } from '../../../persistence/request-write-scope'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type * as PaneStartStatuses from './pane-start-statuses'
import { shownLayouts } from './shown-workspace-layouts'
import {
  notifyLayoutStreamState,
  workspaceLayoutPartitionReadObserver
} from './workspace-layout-frame-observer'
import {
  freshStreamLayouts,
  reconcileWorkspaceLayoutStream
} from './workspace-layout-stream-reconcile'
import { isLayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  addDirtyPartition,
  createStreamFailureLogger,
  LayoutStoreWatcher,
  notifyStreamListeners
} from './workspace-layout-stream-hydration'
import {
  WorkspaceLayoutProjection,
  type DirtyPartitions,
  type ProjectionStore
} from './workspace-layout-projection'
import {
  RemoteLayoutSubscriptionPool,
  type LayoutStreamSubscription
} from './remote-layout-subscription-pool'
import type { RemotePaneHandleResolver } from './remote-pane-handles'
import {
  WindowLayoutSubscriptionPool,
  type LayoutListener,
  type WindowLayoutSubscriptionOptions
} from './window-layout-subscription-pool'

export type { WindowLayoutSubscriptionOptions } from './window-layout-subscription-pool'

/** Partitions written by an operation or task; null when unscoped. */
export type LayoutOperationCommit = { hostIds: readonly WorkspaceSessionPartitionId[] | null }

export type WorkspaceLayoutReads = Pick<
  WorkspaceLayoutStream,
  'onLayoutOperationCommitted' | 'readPartition'
> &
  Partial<Pick<WorkspaceLayoutStream, 'invalidateRoutes'>>

type StreamStore = ProjectionStore &
  Pick<
    RuntimeStore,
    'onWorkspaceSessionWritten' | 'onWorkspaceSessionOperationEnded' | 'onStateWritten'
  >

export class WorkspaceLayoutStream {
  private readonly listeners = new Set<LayoutListener>()
  private readonly windowPool: WindowLayoutSubscriptionPool
  private readonly remotePool: RemoteLayoutSubscriptionPool
  private readonly commitListeners = new Set<(commit: LayoutOperationCommit) => void>()
  private readonly projection: WorkspaceLayoutProjection
  private readonly shown = shownLayouts()
  private readonly watcher = new LayoutStoreWatcher()
  private projecting = false
  private dirty = false
  private touched: DirtyPartitions | null = null
  /** Terminals and pane keys whose live title or start facts changed since the last flush. */
  private liveRefs = new Set<string>()
  /** After a failed flush, recheck every workspace once: its changed refs were dropped. */
  private recheckAll = false
  private flushQueued = false
  private readonly logFailure = createStreamFailureLogger()
  /** Never reset: replies can retain positions across resubscriptions. */
  private seq = 0
  /** A different epoch tells readers they missed this process's frames. */
  private readonly epoch = ORCA_LAYOUT_OWNER_IS_MAIN ? randomUUID() : undefined

  constructor(
    private readonly deps: PaneStartStatuses.PaneFactSources & {
      store: () => StreamStore | null
      homeHostId: (key: string) => WorkspaceSessionPartitionId | null
      liveTitle: (ptyId: string) => string | null
      routeListingToken?: () => unknown
      remoteTerminalHandle?: RemotePaneHandleResolver
    }
  ) {
    this.projection = new WorkspaceLayoutProjection(deps)
    this.windowPool = new WindowLayoutSubscriptionPool({
      epoch: this.epoch,
      getShownLayout: (key) => this.shown.get(key)?.layout,
      getWorkspaceEditorDrafts: (key) => this.projection.editorDraftsOf(key),
      browserHydrationSource: { projection: this.projection, store: deps.store },
      homeHostId: deps.homeHostId,
      logFailure: this.logFailure
    })
    this.remotePool = new RemoteLayoutSubscriptionPool({
      epoch: this.epoch,
      resolver: deps.remoteTerminalHandle,
      getShownLayout: (key) => this.shown.get(key)?.layout,
      shownEntries: () => this.shown,
      keysForRef: (ref) => this.shown.keysFor(ref),
      logFailure: this.logFailure
    })
  }

  subscribe(listener: LayoutListener, options?: { remote?: boolean }): LayoutStreamSubscription {
    this.startAndFlush()
    if (options?.remote && ORCA_LAYOUT_OWNER_IS_MAIN && this.remotePool.active) {
      const sub = this.remotePool.subscribe(
        listener,
        () => this.seq,
        () => this.stopIfEmpty()
      )
      this.watch()
      return sub
    }
    this.listeners.add(listener)
    this.watch()
    return {
      snapshot: [...this.shown].map(([key, { layout }]) => ({ key, layout })),
      seq: this.seq,
      ...(this.epoch ? { epoch: this.epoch } : {}),
      unsubscribe: () => {
        if (this.listeners.delete(listener)) {
          this.stopIfEmpty()
        }
      }
    }
  }

  subscribeRemote = (listener: LayoutListener) => this.subscribe(listener, { remote: true })

  private startAndFlush(): void {
    if (!this.projecting) {
      this.projecting = true
      this.projection.clear()
      this.shown.clear()
      this.remotePool.clear()
      this.dirty = true
    }
    this.flush()
  }

  private stopIfEmpty(): void {
    if (this.listeners.size + this.remotePool.size > 0) {
      return
    }
    this.projecting = false
    this.dirty = false
    this.liveRefs.clear()
    this.windowPool.clearPendingDraftWrites()
    this.recheckAll = false
    this.shown.clear()
    this.remotePool.clear()
    this.watch()
  }

  /** Observe committed operations/tasks even without layout subscribers. */
  onLayoutOperationCommitted(listener: (commit: LayoutOperationCommit) => void): () => void {
    this.commitListeners.add(listener)
    this.watch()
    return () => {
      this.commitListeners.delete(listener)
      this.watch()
    }
  }

  /** Shared read-only partition while subscribed, otherwise loaded per call; tests freeze it. Null without a Store. */
  readPartition(hostId: WorkspaceSessionPartitionId): LoadedWorkspaceLayoutRead | null {
    const loaded = this.projection.loaded(hostId, this.watcher.active)
    if (loaded) {
      workspaceLayoutPartitionReadObserver()?.(loaded)
    }
    return loaded
  }

  /** Mark cached workspace-to-host routing dirty after non-catalog changes (terminal registration, listing refresh). */
  invalidateRoutes = (keys?: Iterable<string>): void => this.projection.invalidateRoutes(keys)

  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  markLiveTitlesDirty(ref: string): void {
    if (this.projecting) {
      this.liveRefs.add(ref)
      this.schedule()
    }
  }

  /** `ref` is the ptyId whose remote handle/liveness changed; omit to recheck all remote workspaces. */
  markRemoteHandlesDirty(ref?: string): void {
    if (this.projecting && this.remotePool.markDirty(ref)) {
      this.schedule()
    }
  }

  /** Per-window subscription with gapless local sequence (D7). */
  subscribeForWindow(options: WindowLayoutSubscriptionOptions) {
    return this.windowPool.subscribe(options, (listener) => this.subscribe(listener))
  }

  /** Publish ownership transfers synchronously: new owner gets full layout, old owner gets removed. */
  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void {
    if (this.projecting && workspaces.length > 0) {
      this.flush()
      this.windowPool.publishOwnerChange(
        workspaces,
        this.listeners,
        () => ++this.seq,
        this.remotePool.listeners
      )
    }
  }

  /** The only reply naming a frame: once the request and the writes it queued settle, the frame that shows them. A refusal passes through, a failure throws. */
  async replyAfterCommit<T extends object>(
    request: () => Promise<T>,
    windowKey?: string
  ): Promise<T & { frameSeq: number }> {
    // Switch point: a window-owned build answers as before, without waiting on the request's writes.
    const result = await (ORCA_LAYOUT_OWNER_IS_MAIN ? afterRequestWrites(request) : request())
    this.flush()
    if (this.projecting && !this.recheckAll) {
      notifyLayoutStreamState(
        this.shown,
        () => freshStreamLayouts(this.projection, this.deps),
        'replyAfterCommit'
      )
    }
    // Fall back to the global sequence only when no per-window subscription is attached (e.g. headless/RPC).
    const windowSeq =
      windowKey !== undefined ? this.windowPool.readSeqForWindow(windowKey) : undefined
    return { ...result, frameSeq: windowSeq ?? this.seq }
  }

  private watch(): void {
    this.watcher.sync(
      this.listeners.size + this.remotePool.size + this.commitListeners.size > 0,
      this.deps.store,
      {
        onWritten: (hostId, workspaces, refs) => this.markDirty(hostId, workspaces, refs),
        onOperationEnded: () => this.flush(),
        onCatalogWritten: () => this.projection.invalidateRoutes()
      },
      () => this.projection.clear()
    )
  }

  private schedule(): void {
    if (!this.flushQueued) {
      this.flushQueued = true
      // Coalesces a burst of unscoped writes and title changes in one task into one flush.
      queueMicrotask(() => {
        this.flushQueued = false
        this.flush()
      })
    }
  }

  private markDirty(
    hostId: WorkspaceSessionPartitionId | null,
    workspaces?: ReadonlySet<string>,
    refs?: ReadonlySet<string>
  ): void {
    this.projection.invalidate(hostId, workspaces, refs)
    if (this.projecting) {
      this.dirty = true
      this.windowPool.noteDraftWrite(workspaces)
    }
    if (this.commitListeners.size > 0) {
      this.touched = addDirtyPartition(this.touched, hostId)
    }
    this.schedule()
  }

  private flush(): void {
    const { dirty, touched, liveRefs } = this
    const remoteDirty = this.remotePool.takeDirty()
    this.touched = null
    if (dirty || liveRefs.size > 0) {
      this.dirty = false
      this.liveRefs = new Set()
      // A failed projection is logged once; it never reaches the write that notified it.
      try {
        const recheckAll = this.recheckAll
        this.recheckAll = false
        reconcileWorkspaceLayoutStream({
          reproject: dirty,
          hasStateWatcher: this.watcher.hasStateWatcher,
          liveRefs,
          remoteDirty,
          recheckAll,
          epoch: this.epoch,
          shown: this.shown,
          projection: this.projection,
          sources: this.deps,
          remotePool: this.remotePool,
          localCount: this.listeners.size,
          nextSeq: () => ++this.seq,
          deliverLocal: (event) => this.deliver(event)
        })
        if (dirty) {
          this.windowPool.flushPendingEditorDrafts()
        }
      } catch (error) {
        if (
          (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
          isLayoutCacheOracleError(error)
        ) {
          throw error
        }
        // A partial cache update requires reprojection of every partition on the next write.
        this.projection.forgetPartitions(true)
        this.recheckAll = true
        this.remotePool.markRecheckAll()
        this.logFailure('projection', error)
      }
    } else {
      this.remotePool.flushOnly(
        remoteDirty,
        () => ++this.seq,
        (empty) => this.deliver(empty)
      )
    }
    if (touched !== null) {
      notifyStreamListeners(
        this.commitListeners,
        { hostIds: touched === 'all' ? null : [...touched] },
        'commit listener',
        this.logFailure
      )
    }
  }

  private deliver(event: WorkspaceLayoutStreamEvent): void {
    notifyStreamListeners(this.listeners, event, 'listener', this.logFailure)
  }
}
