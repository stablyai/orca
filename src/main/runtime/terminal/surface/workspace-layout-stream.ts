// Reproject changed Store partitions (only the workspaces a write reported, when it did) only while subscribed; overlay live titles without reloading, rechecking only the workspaces that show a changed pane.
// Emit one records frame per operation, coalescing unscoped writes per task.

import { randomUUID } from 'node:crypto'
import { afterRequestWrites } from '../../../persistence/request-write-scope'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import { shownLayouts } from './shown-workspace-layouts'
import {
  notifyLayoutStreamState,
  workspaceLayoutPartitionReadObserver
} from './workspace-layout-frame-observer'
import {
  buildLocalLayoutSubscription,
  createLayoutStreamPools,
  freshStreamLayouts,
  runLayoutStreamFlushPass,
  type WorkspaceLayoutStreamDeps
} from './workspace-layout-stream-reconcile'
import {
  addDirtyPartition,
  createStreamFailureLogger,
  LayoutStoreWatcher,
  notifyStreamListeners,
  resolveReplyFrameSeq
} from './workspace-layout-stream-hydration'
import { WorkspaceLayoutProjection, type DirtyPartitions } from './workspace-layout-projection'
import type {
  LayoutStreamSubscription,
  RemoteLayoutSubscriptionPool
} from './remote-layout-subscription-pool'
import type {
  LayoutListener,
  WindowLayoutSubscriptionOptions,
  WindowLayoutSubscriptionPool
} from './window-layout-subscription-pool'
import { OpenFilesDraftChangeTracker } from './open-files-draft-change-tracker'

export type { WindowLayoutSubscriptionOptions } from './window-layout-subscription-pool'

/** Partitions written by an operation or task; null when unscoped. */
type LayoutOperationCommit = { hostIds: readonly WorkspaceSessionPartitionId[] | null }

export type WorkspaceLayoutReads = Pick<
  WorkspaceLayoutStream,
  'onLayoutOperationCommitted' | 'readPartition'
> &
  Partial<Pick<WorkspaceLayoutStream, 'invalidateRoutes'>>

export class WorkspaceLayoutStream {
  private readonly listeners = new Set<LayoutListener>()
  private readonly windowPool: WindowLayoutSubscriptionPool
  private readonly remotePool: RemoteLayoutSubscriptionPool
  private readonly commitListeners = new Set<(commit: LayoutOperationCommit) => void>()
  private readonly projection: WorkspaceLayoutProjection
  private readonly shown = shownLayouts()
  private readonly watcher = new LayoutStoreWatcher()
  private readonly openFilesTracker = new OpenFilesDraftChangeTracker()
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
  private readonly epoch = randomUUID()

  constructor(private readonly deps: WorkspaceLayoutStreamDeps) {
    this.projection = new WorkspaceLayoutProjection(deps)
    const pools = createLayoutStreamPools({
      epoch: this.epoch,
      shown: this.shown,
      projection: this.projection,
      store: deps.store,
      homeHostId: deps.homeHostId,
      remoteTerminalHandle: deps.remoteTerminalHandle,
      remoteGroupIds: deps.remoteGroupIds,
      equalizeSplits: deps.equalizeSplits,
      logFailure: this.logFailure
    })
    this.windowPool = pools.windowPool
    this.remotePool = pools.remotePool
  }

  subscribe(
    listener: LayoutListener,
    options?: { remote?: boolean; onInvalidated?: () => void }
  ): LayoutStreamSubscription {
    this.startAndFlush()
    // A failed flush can invalidate the last peer and clear the projection.
    if (!this.projecting || this.recheckAll) {
      this.startAndFlush()
    }
    if (options?.remote && this.remotePool.active) {
      let sub: LayoutStreamSubscription
      try {
        if (!this.projecting || this.recheckAll) {
          throw new Error('Workspace layout is unavailable')
        }
        sub = this.remotePool.subscribe(
          listener,
          () => this.seq,
          () => this.stopIfEmpty(),
          options.onInvalidated
        )
      } catch (error) {
        // A failed first projection leaves no watcher to keep the shown layouts current.
        this.stopIfEmpty()
        throw error
      }
      this.watch()
      return sub
    }
    this.listeners.add(listener)
    this.watch()
    return buildLocalLayoutSubscription({
      shown: this.shown,
      seq: this.seq,
      epoch: this.epoch,
      listeners: this.listeners,
      listener,
      onEmpty: () => this.stopIfEmpty()
    })
  }

  subscribeRemote = (listener: LayoutListener) => this.subscribe(listener, { remote: true })

  private startAndFlush(): void {
    if (!this.projecting) {
      this.projection.clear()
      this.shown.clear()
      this.remotePool.clear()
      this.openFilesTracker.seed(this.deps.store())
      this.projecting = true
      this.dirty = true
    } else if (this.recheckAll) {
      this.dirty = true
    }
    this.flush()
  }

  private stopIfEmpty(): void {
    if (this.listeners.size + this.remotePool.size > 0) {
      return
    }
    this.projecting = this.dirty = this.recheckAll = false
    this.liveRefs.clear()
    this.windowPool.clearPendingDraftWrites()
    this.openFilesTracker.clear()
    this.shown.clear()
    this.remotePool.clear()
    this.watch()
  }

  onLayoutOperationCommitted(listener: (commit: LayoutOperationCommit) => void): () => void {
    this.commitListeners.add(listener)
    this.watch()
    return () => {
      this.commitListeners.delete(listener)
      this.watch()
    }
  }

  readPartition(hostId: WorkspaceSessionPartitionId): LoadedWorkspaceLayoutRead | null {
    const loaded = this.projection.loaded(hostId, this.watcher.active)
    if (loaded) {
      workspaceLayoutPartitionReadObserver()?.(loaded)
    }
    return loaded
  }

  invalidateRoutes = (keys?: Iterable<string>): void => this.projection.invalidateRoutes(keys)
  invalidatePartitionExclusion = (hostId: WorkspaceSessionPartitionId): void => {
    this.projection.invalidateRoutes()
    this.markDirty(hostId)
  }
  markLiveTitlesDirty(ref: string): void {
    if (this.projecting) {
      this.liveRefs.add(ref)
      if (!this.isSuppressedForQuit()) {
        this.schedule()
      }
    }
  }
  markRemoteHandlesDirty(ref?: string): void {
    if (this.projecting && this.remotePool.markDirty(ref) && !this.isSuppressedForQuit()) {
      this.schedule()
    }
  }
  subscribeForWindow = (options: WindowLayoutSubscriptionOptions) =>
    this.windowPool.subscribe(options, (listener) => this.subscribe(listener))
  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void {
    if (this.projecting && workspaces.length > 0 && !this.isSuppressedForQuit()) {
      this.flush()
      this.windowPool.publishOwnerChange(
        workspaces,
        this.listeners,
        () => ++this.seq,
        this.remotePool.listeners,
        (keys) => this.remotePool.projectOwnerChange(keys)
      )
      if (this.remotePool.hasDirty) {
        this.schedule()
      }
    }
  }

  /** Re-arm one reconcile if writes arrived while flushes were suppressed during an aborted quit. */
  resumeAfterQuitAborted(): void {
    if (
      !this.isSuppressedForQuit() &&
      (this.dirty || this.liveRefs.size > 0 || this.touched !== null || this.remotePool.hasDirty)
    ) {
      this.flush()
    }
  }

  /** The only reply naming a frame: once the request and the writes it queued settle, the frame that shows them. A refusal passes through, a failure throws. */
  async replyAfterCommit<T extends object>(
    request: () => Promise<T>,
    windowKey?: string
  ): Promise<T & { frameSeq: number }> {
    // Wait for pending writes before answering the layout request.
    const result = await afterRequestWrites(request)
    // Explicit layout RPCs during a quit prompt (e.g. Save & Close) must still deliver their answering frame.
    this.flush({ forceDuringQuit: true })
    if (this.projecting && !this.recheckAll && !this.isSuppressedForQuit()) {
      notifyLayoutStreamState(
        this.shown,
        () => freshStreamLayouts(this.projection, this.deps),
        'replyAfterCommit'
      )
    }
    const windowSeq =
      windowKey !== undefined ? this.windowPool.readSeqForWindow(windowKey) : undefined
    return { ...result, frameSeq: resolveReplyFrameSeq(result, windowSeq, this.seq) }
  }

  private watch(): void {
    this.watcher.sync(
      this.listeners.size + this.remotePool.size + this.commitListeners.size > 0,
      this.deps.store,
      {
        onWritten: (hostId, workspaces, refs) => this.markDirty(hostId, workspaces, refs),
        onOperationEnded: () => this.flush(),
        onCatalogWritten: () => this.projection.invalidateRoutes(),
        onRetainedSourceVisibilityChanged: this.deps.refreshRetainedSourceExclusions
          ? () =>
              this.deps.refreshRetainedSourceExclusions?.((hostId) =>
                this.invalidatePartitionExclusion(hostId)
              )
          : undefined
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

  private isSuppressedForQuit(): boolean {
    return this.deps.isQuitting?.() === true
  }

  private markDirty(
    hostId: WorkspaceSessionPartitionId | null,
    workspaces?: ReadonlySet<string>,
    refs?: ReadonlySet<string>
  ): void {
    this.projection.invalidate(hostId, workspaces, refs)
    if (this.projecting) {
      this.dirty = true
      if (this.openFilesTracker.hasChange(this.deps.store(), hostId)) {
        this.windowPool.noteDraftWrite(workspaces)
      }
    }
    if (this.commitListeners.size > 0) {
      this.touched = addDirtyPartition(this.touched, hostId)
    }
    if (!this.isSuppressedForQuit()) {
      this.schedule()
    }
  }

  private flush(options?: { forceDuringQuit?: boolean }): void {
    const suppressedForQuit = this.isSuppressedForQuit()
    if (suppressedForQuit && options?.forceDuringQuit !== true) {
      return
    }
    const { dirty, liveRefs } = this
    // Keep commit notifications deferred while ownership is frozen for quit so cancel replays them after thaw.
    const touched = suppressedForQuit ? null : this.touched
    const remoteDirty = this.remotePool.takeDirty()
    if (!suppressedForQuit) {
      this.touched = null
    }
    let recheckAll = false
    if (dirty || liveRefs.size > 0) {
      this.dirty = false
      this.liveRefs = new Set()
      recheckAll = this.recheckAll
      this.recheckAll = false
    }
    if (
      runLayoutStreamFlushPass({
        reproject: dirty,
        hasStateWatcher: this.watcher.hasStateWatcher,
        liveRefs,
        remoteDirty,
        recheckAll,
        epoch: this.epoch,
        shown: this.shown,
        projection: this.projection,
        sources: this.deps,
        windowPool: this.windowPool,
        remotePool: this.remotePool,
        localCount: this.listeners.size,
        nextSeq: () => ++this.seq,
        deliverLocal: this.deliver,
        logFailure: this.logFailure
      })
    ) {
      this.recheckAll = true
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

  private deliver: LayoutListener = (event, closes) =>
    notifyStreamListeners(this.listeners, event, 'listener', this.logFailure, closes)
}
