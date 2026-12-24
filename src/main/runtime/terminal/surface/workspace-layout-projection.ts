// Reproject dirty Store partitions from the single shared saved-partition cache + thin runtime overlay, publishing each workspace only from its owning partition.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { EditorDraft } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  diffTwinRouteListingTokens,
  MAX_INCREMENTAL_ROUTE_KEYS
} from '../../workspaces/session-hosts/twin-repo-route-token'
import { verifyIncrementalProjectionRoutes } from './partition-reload-oracle'
import {
  projectFreshStorePartitions,
  runtimeLayoutLoadContext,
  type ProjectedLayout,
  type ProjectedPartition,
  type ProjectionStore
} from './projected-layout-partition'
import {
  readPartitionEditorDrafts,
  readProjectedPartitionBrowserHydration,
  recordPendingRouteKeys,
  type WorkspaceBrowserHydration
} from './workspace-layout-stream-hydration'
import {
  applyIncrementalProjectionRoutes,
  readUnwatchedOverlaidPartition,
  refreshProjectedPartition,
  type UnwatchedOverlayEntry
} from './projected-partition-refresh'
import {
  forgetSavedPartitionLayout,
  pruneSavedPartitionHosts,
  savedPartitionRefHolders
} from './saved-partition-layout-cache'

export { runtimeLayoutLoadContext, type ProjectedLayout, type ProjectionStore }

export type DirtyPartitions = Set<WorkspaceSessionPartitionId> | 'all'

/** Per partition, the workspaces written since its last load, or 'whole' when a write did not say. */
type StaleWorkspaces = Map<WorkspaceSessionPartitionId, Set<string> | 'whole'> | 'all'

export class WorkspaceLayoutProjection {
  published = new Map<string, ProjectedLayout>()
  private partitions = new Map<WorkspaceSessionPartitionId, ProjectedPartition>()
  private readonly unwatchedOverlays = new Map<WorkspaceSessionPartitionId, UnwatchedOverlayEntry>()
  private lastStore: ProjectionStore | null = null
  private stale: StaleWorkspaces = 'all'
  private routedHostIds: readonly WorkspaceSessionPartitionId[] = []
  private routedListingToken: unknown = undefined
  private routesDirty = true
  private dirtyRouteKeys = new Set<string>()
  private pendingRouteKeys = new Map<WorkspaceSessionPartitionId, Set<string> | 'whole'>()
  /** Keep routing failures separate so they cannot suppress later projection/listener errors. */
  private routingFailureLogged = false

  constructor(
    private readonly deps: {
      store: () => ProjectionStore | null
      homeHostId: (key: string) => WorkspaceSessionPartitionId | null
      /** Opaque token that changes whenever worktree listings change (e.g. twin-repo re-homes). */
      routeListingToken?: () => unknown
      /** Excludes pure-client paired runtime:* partitions so local caches never index display-only copies. */
      isExcludedPartition?: (hostId: WorkspaceSessionPartitionId) => boolean
    }
  ) {}

  /** Reset local projection/stream view without wiping the shared saved-partition cache. */
  clear(): void {
    this.published.clear()
    this.forgetPartitions(false)
  }

  /** Discard local partition projections; pass `resetSavedCache: true` on error recovery to force a fresh base load. */
  forgetPartitions(resetSavedCache = false): void {
    this.partitions.clear()
    this.unwatchedOverlays.clear()
    if (resetSavedCache) {
      const store = this.deps.store()
      if (store) {
        forgetSavedPartitionLayout(store)
      }
    }
    this.stale = 'all'
    this.routedHostIds = []
    this.routedListingToken = undefined
    this.routesDirty = true
    this.dirtyRouteKeys.clear()
    this.pendingRouteKeys.clear()
  }

  invalidateRoutes(keys?: Iterable<string>): void {
    if (this.routesDirty) {
      return
    }
    if (!keys || this.routedHostIds.length === 0) {
      this.routesDirty = true
      this.dirtyRouteKeys.clear()
      return
    }
    let addedAny = false
    for (const key of keys) {
      addedAny = true
      this.dirtyRouteKeys.add(key)
      const wsKey = worktreeWorkspaceKey(key)
      if (wsKey !== key) {
        this.dirtyRouteKeys.add(wsKey)
      }
      if (this.dirtyRouteKeys.size > MAX_INCREMENTAL_ROUTE_KEYS) {
        this.routesDirty = true
        this.dirtyRouteKeys.clear()
        return
      }
    }
    if (!addedAny) {
      this.routesDirty = true
      this.dirtyRouteKeys.clear()
    }
  }

  /** `workspaces` absent: any workspace of the partition may have changed. `refs`: share refs naming more written workspaces. */
  invalidate(
    hostId: WorkspaceSessionPartitionId | null,
    workspaces?: ReadonlySet<string>,
    refs?: ReadonlySet<string>
  ): void {
    const store = this.syncStore()
    if (hostId !== null) {
      const partitionIds: readonly WorkspaceSessionPartitionId[] | undefined =
        store?.getAllWorkspaceSessionPartitionIds?.() ?? store?.getWorkspaceSessionHostIds?.()
      if (store && partitionIds && !partitionIds.includes(hostId)) {
        this.unwatchedOverlays.delete(hostId)
        forgetSavedPartitionLayout(store, hostId)
      }
    }
    if (hostId === null || this.stale === 'all') {
      this.stale = 'all'
      return
    }
    const pending = this.stale.get(hostId)
    const written = workspaces && savedPartitionRefHolders(store, hostId, workspaces, refs)
    // A write that names no workspaces reloads the whole partition.
    if (!written || pending === 'whole') {
      this.stale.set(hostId, 'whole')
    } else {
      this.stale.set(hostId, new Set([...(pending ?? []), ...written]))
    }
  }

  /** Read one partition with runtime overlay applied; null without a Store or session. */
  loaded(hostId: WorkspaceSessionPartitionId, keep: boolean): LoadedWorkspaceLayoutRead | null {
    return keep
      ? this.cachedPartition(hostId).loaded
      : readUnwatchedOverlaidPartition(hostId, this.syncStore(), this.unwatchedOverlays)
  }

  project(): Map<string, ProjectedLayout> {
    return this.projectChanged(false).published
  }

  /** Project dirty partitions; when `canTrustRouteCache` is true and only known keys reloaded across unchanged hosts, update only those keys. */
  projectChanged(canTrustRouteCache: boolean): {
    published: Map<string, ProjectedLayout>
    changedKeys: ReadonlySet<string> | null
  } {
    const store = this.syncStore()
    const rawHostIds = store?.getWorkspaceSessionHostIds?.() ?? []
    const hostIds = this.deps.isExcludedPartition
      ? rawHostIds.filter((hostId) => !this.deps.isExcludedPartition?.(hostId))
      : rawHostIds
    if (store) {
      const allPartitionIds = store.getAllWorkspaceSessionPartitionIds?.() ?? rawHostIds
      pruneSavedPartitionHosts(store, allPartitionIds)
      const active = new Set<WorkspaceSessionPartitionId>(allPartitionIds)
      for (const hostId of this.unwatchedOverlays.keys()) {
        if (!active.has(hostId)) {
          this.unwatchedOverlays.delete(hostId)
        }
      }
    }
    const partitions = new Map<WorkspaceSessionPartitionId, ProjectedPartition>(
      hostIds.map((hostId) => [hostId, this.cachedPartition(hostId)])
    )
    this.partitions = partitions
    const pending = this.pendingRouteKeys
    this.pendingRouteKeys = new Map()
    const listingToken = this.deps.routeListingToken?.()
    const twinRouteDiff =
      listingToken === this.routedListingToken
        ? null
        : diffTwinRouteListingTokens(this.routedListingToken, listingToken)
    const listingCompatible = listingToken === this.routedListingToken || twinRouteDiff !== null
    const sameHosts =
      hostIds.length > 0 &&
      hostIds.length === this.routedHostIds.length &&
      hostIds.every((hostId, index) => hostId === this.routedHostIds[index])
    const canIncremental =
      canTrustRouteCache &&
      !this.routesDirty &&
      listingCompatible &&
      sameHosts &&
      this.published.size > 0 &&
      [...pending.values()].every((keys) => keys !== 'whole')
    if (canIncremental) {
      const changedKeys = applyIncrementalProjectionRoutes({
        published: this.published,
        partitions,
        dirtyRouteKeys: this.dirtyRouteKeys,
        twinRouteDiff,
        pending,
        homeOf: (key, unroutable) => this.homeOf(key, unroutable)
      })
      if (twinRouteDiff) {
        this.routedListingToken = listingToken
      }
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        verifyIncrementalProjectionRoutes(this.published, () => this.route(partitions))
      }
      return { published: this.published, changedKeys }
    }
    recordLayoutFallback('projection.full_route')
    this.published = this.route(partitions)
    this.routedHostIds = [...hostIds]
    this.routedListingToken = listingToken
    this.routesDirty = false
    this.dirtyRouteKeys.clear()
    return { published: this.published, changedKeys: null }
  }

  projectFresh(): Map<string, ProjectedLayout> {
    return projectFreshStorePartitions(
      this.deps.store(),
      this.published,
      (k, u) => this.homeOf(k, u),
      this.deps.isExcludedPartition
    )
  }

  private syncStore(): ProjectionStore | null {
    const store = this.deps.store()
    if (store !== this.lastStore) {
      this.lastStore = store
      // Keep `published` intact during read-only `loaded()` calls so title-only reconciles still see projected layouts.
      this.forgetPartitions(false)
    }
    return store
  }

  /** Read a workspace's writable dirty drafts from its cached owning partition (desktop windows only, H6). */
  editorDraftsOf(key: string): Record<string, EditorDraft> | undefined {
    const home = this.homeOf(key, new Set())
    return home ? readPartitionEditorDrafts(this.partitions.get(home), key) : undefined
  }

  /** Read a workspace's saved browser hydration without forcing full-partition map materialization. */
  browserHydrationOf(key: string): WorkspaceBrowserHydration | undefined {
    const home = this.homeOf(key, new Set())
    if (!home) {
      return undefined
    }
    const partition = this.cachedPartition(home)
    return readProjectedPartitionBrowserHydration(
      partition,
      key,
      this.syncStore()?.getWorkspaceSession?.(home)
    )
  }

  private cachedPartition(hostId: WorkspaceSessionPartitionId): ProjectedPartition {
    const store = this.syncStore()
    if (this.stale === 'all') {
      const partitionIds =
        store?.getAllWorkspaceSessionPartitionIds?.() ?? store?.getWorkspaceSessionHostIds?.() ?? []
      this.stale = new Map(partitionIds.map((id) => [id, 'whole' as const]))
      this.partitions.clear()
      this.pendingRouteKeys.clear()
      this.routesDirty = true
      this.dirtyRouteKeys.clear()
    }
    const { partition, routeKeys } = refreshProjectedPartition({
      hostId,
      store,
      cached: this.partitions.get(hostId),
      pending: this.stale.get(hostId)
    })
    if (routeKeys !== null) {
      recordPendingRouteKeys(this.pendingRouteKeys, hostId, routeKeys)
    }
    this.partitions.set(hostId, partition)
    this.stale.delete(hostId)
    return partition
  }

  private route(
    partitions: Map<WorkspaceSessionPartitionId, ProjectedPartition>
  ): Map<string, ProjectedLayout> {
    const projected = new Map<string, ProjectedLayout>()
    const unroutable = new Set<string>()
    for (const [hostId, partition] of partitions) {
      for (const [key, workspace] of partition.workspaces()) {
        if (this.homeOf(key, unroutable) === hostId) {
          projected.set(key, workspace)
        }
      }
    }
    for (const key of unroutable) {
      const kept = this.published.get(key)
      if (kept && !projected.has(key)) {
        projected.set(key, kept)
      }
    }
    return projected
  }

  /** Record unroutable keys without stopping peers; guessing a repeated repo/path could publish another host's copy. */
  private homeOf(key: string, unroutable: Set<string>): WorkspaceSessionPartitionId | null {
    try {
      return this.deps.homeHostId(key)
    } catch (error) {
      unroutable.add(key)
      if (!this.routingFailureLogged) {
        this.routingFailureLogged = true
        console.warn('[workspace-layout] layout stream routing failed:', error)
      }
      return null
    }
  }
}
