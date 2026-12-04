// Reproject changed Store partitions (only the workspaces a write reported, when it did) only while subscribed; overlay live titles without reloading, rechecking only the workspaces that show a changed pane.
// Main-owned layouts emit one records frame per operation, coalescing unscoped writes per task; window-owned layouts emit whole workspaces.

import { randomUUID } from 'node:crypto'
import { afterRequestWrites } from '../../../persistence/request-write-scope'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type * as PaneStartStatuses from './pane-start-statuses'
import {
  diffShownWorkspaceChanges,
  laidLayout,
  shownLayouts,
  updateShownLayouts
} from './shown-workspace-layouts'
import {
  captureObservedShown,
  notifyLayoutStreamState,
  workspaceLayoutPartitionReadObserver
} from './workspace-layout-frame-observer'
import { addDirtyPartition, watchWorkspaceLayoutStore } from './workspace-layout-stream-hydration'
import {
  WorkspaceLayoutProjection,
  type DirtyPartitions,
  type ProjectionStore
} from './workspace-layout-projection'
import { isLayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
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
  private readonly commitListeners = new Set<(commit: LayoutOperationCommit) => void>()
  private readonly projection: WorkspaceLayoutProjection
  private readonly shown = shownLayouts()
  private stopWatching: (() => void) | null = null
  private hasStateWatcher = false
  private projecting = false
  private dirty = false
  private touched: DirtyPartitions | null = null
  /** Terminals and pane keys whose live title or start facts changed since the last flush. */
  private liveRefs = new Set<string>()
  /** After a failed flush, recheck every workspace once: its changed refs were dropped. */
  private recheckAll = false
  private flushQueued = false
  private failureLogged = false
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
    }
  ) {
    this.projection = new WorkspaceLayoutProjection(deps)
    this.windowPool = new WindowLayoutSubscriptionPool({
      epoch: this.epoch,
      getShownLayout: (key) => this.shown.get(key)?.layout,
      getWorkspaceEditorDrafts: (key) => this.projection.editorDraftsOf(key),
      browserHydrationSource: { projection: this.projection, store: deps.store },
      homeHostId: deps.homeHostId,
      logFailure: (what, error) => this.logFailure(what, error)
    })
  }

  subscribe(listener: LayoutListener): {
    snapshot: { key: string; layout: PublishedWorkspaceLayout }[]
    seq: number
    /** Present only in main-owned layouts. */
    epoch?: string
    unsubscribe: () => void
  } {
    if (!this.projecting) {
      this.projecting = true
      this.projection.clear()
      this.shown.clear()
      this.dirty = true
    }
    // Flush pending changes before adding the subscriber so its snapshot is current.
    this.flush()
    this.listeners.add(listener)
    this.watch()
    const snapshot = [...this.shown].map(([key, { layout }]) => ({ key, layout }))
    return {
      snapshot,
      seq: this.seq,
      ...(this.epoch ? { epoch: this.epoch } : {}),
      unsubscribe: () => {
        if (!this.listeners.delete(listener) || this.listeners.size > 0) {
          return
        }
        this.projecting = false
        // A flush already queued finds nothing to project.
        this.dirty = false
        this.liveRefs.clear()
        this.windowPool.clearPendingDraftWrites()
        this.recheckAll = false
        this.shown.clear()
        this.watch()
      }
    }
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
    const loaded = this.projection.loaded(hostId, this.stopWatching !== null)
    if (loaded) {
      workspaceLayoutPartitionReadObserver()?.(loaded)
    }
    return loaded
  }

  /** Mark cached workspace-to-host routing dirty after non-catalog changes (terminal registration, listing refresh). */
  invalidateRoutes(keys?: Iterable<string>): void {
    this.projection.invalidateRoutes(keys)
  }

  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  markLiveTitlesDirty(ref: string): void {
    if (!this.projecting) {
      return
    }
    this.liveRefs.add(ref)
    this.schedule()
  }

  /** Per-window subscription with gapless local sequence (D7). */
  subscribeForWindow(options: WindowLayoutSubscriptionOptions) {
    return this.windowPool.subscribe(options, (listener) => this.subscribe(listener))
  }

  /** Publish ownership transfers synchronously: new owner gets full layout, old owner gets removed. */
  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void {
    if (this.projecting && workspaces.length > 0) {
      this.flush()
      this.windowPool.publishOwnerChange(workspaces, this.listeners, () => ++this.seq)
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
      notifyLayoutStreamState(this.shown, () => this.freshLayouts(), 'replyAfterCommit')
    }
    // Fall back to the global sequence only when no per-window subscription is attached (e.g. headless/RPC).
    const windowSeq =
      windowKey !== undefined ? this.windowPool.readSeqForWindow(windowKey) : undefined
    return { ...result, frameSeq: windowSeq ?? this.seq }
  }

  private watch(): void {
    const wanted = this.listeners.size > 0 || this.commitListeners.size > 0
    if (wanted && !this.stopWatching) {
      const watched = watchWorkspaceLayoutStore(this.deps.store(), {
        onWritten: (hostId, workspaces, refs) => this.markDirty(hostId, workspaces, refs),
        onOperationEnded: () => this.flush(),
        onCatalogWritten: () => this.projection.invalidateRoutes()
      })
      this.stopWatching = watched.stop
      this.hasStateWatcher = watched.hasStateWatcher
    } else if (!wanted && this.stopWatching) {
      this.stopWatching()
      this.stopWatching = null
      this.hasStateWatcher = false
      // Discard projections when unwatched writes can no longer invalidate them.
      this.projection.clear()
    }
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
    this.touched = null
    if (dirty || liveRefs.size > 0) {
      this.dirty = false
      this.liveRefs = new Set()
      // A failed projection is logged once; it never reaches the write that notified it.
      try {
        this.reconcile(dirty, liveRefs)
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
        this.logFailure('projection', error)
      }
    }
    if (touched !== null) {
      const commit = { hostIds: touched === 'all' ? null : [...touched] }
      for (const listener of this.commitListeners) {
        try {
          listener(commit)
        } catch (error) {
          this.logFailure('commit listener', error)
        }
      }
    }
  }

  private logFailure(what: string, error: unknown): void {
    if (!this.failureLogged) {
      this.failureLogged = true
      console.warn(`[workspace-layout] layout stream ${what} failed:`, error)
    }
  }

  private reconcile(reproject: boolean, liveRefs: ReadonlySet<string>): void {
    const projected = reproject
      ? this.projection.projectChanged(this.hasStateWatcher)
      : { published: this.projection.published, changedKeys: null }
    const next = projected.published
    const recheckAll = this.recheckAll
    this.recheckAll = false
    const before = captureObservedShown(this.shown)
    const phase = reproject ? 'reconcile' : 'reconcile-titles'
    const fresh = () => this.freshLayouts()
    const { removed, changed } = updateShownLayouts(this.shown, next, this.deps, {
      liveRefs,
      reprojected: reproject,
      recheckAll,
      changedKeys: projected.changedKeys
    })
    // Switch point: a window-owned build sends each workspace whole, one frame each.
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || !this.epoch) {
      for (const key of removed) {
        this.deliver({ type: 'removed', key, seq: ++this.seq })
      }
      for (const [key, { current }] of changed) {
        this.deliver({ type: 'workspace', key, layout: current.layout, seq: ++this.seq })
      }
      return
    }
    // The first subscriber's own projection reaches no one: its snapshot holds it.
    if (this.listeners.size === 0) {
      notifyLayoutStreamState(this.shown, fresh, `${phase}-initial`)
      return
    }
    const workspaces = diffShownWorkspaceChanges(removed, changed)
    if (workspaces.length === 0) {
      notifyLayoutStreamState(this.shown, fresh, `${phase}-empty`)
      return
    }
    const frame = { type: 'records' as const, epoch: this.epoch, seq: ++this.seq, workspaces }
    this.deliver(frame)
    notifyLayoutStreamState(this.shown, fresh, `${phase}-frame`, frame, before, !reproject)
  }

  private freshLayouts(): Map<string, PublishedWorkspaceLayout> {
    return new Map(
      [...this.projection.projectFresh()].map(([key, { layout }]) => [
        key,
        laidLayout(layout, this.deps)
      ])
    )
  }

  private deliver(event: WorkspaceLayoutStreamEvent): void {
    for (const listener of this.listeners) {
      // Isolate listener failures so peers still receive the published frame.
      try {
        listener(event)
      } catch (error) {
        this.logFailure('listener', error)
      }
    }
  }
}
