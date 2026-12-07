// Reproject dirty Store partitions (only the workspaces a write reported, when it did) and publish each workspace only from its owning partition.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { UnwatchedPartitionCache } from './unwatched-partition-cache'
import {
  ProjectedPartition,
  runtimeLayoutLoadContext,
  scopedRoutesMatchPublished,
  type ProjectedLayout
} from './projected-layout-partition'
import { loadWholePartition, reloadWorkspaces } from './workspace-layout-partition-reload'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import {
  verifyIncrementalProjectionRoutes,
  verifyPartialPartitionReload
} from './partition-reload-oracle'

export { runtimeLayoutLoadContext, type ProjectedLayout }

export type ProjectionStore = Pick<
  RuntimeStore,
  | 'getWorkspaceSession'
  | 'getWorkspaceSessionHostIds'
  | 'getPtyBindingGeneration'
  | 'getPtyBindingGenerationVersion'
  | 'getHeldLayouts'
>

export type DirtyPartitions = Set<WorkspaceSessionPartitionId> | 'all'

/** Per partition, the workspaces written since its last load, or 'whole' when a write did not say. */
type StaleWorkspaces = Map<WorkspaceSessionPartitionId, Set<string> | 'whole'> | 'all'

export class WorkspaceLayoutProjection {
  published = new Map<string, ProjectedLayout>()
  private partitions = new Map<WorkspaceSessionPartitionId, ProjectedPartition>()
  private readonly unwatched = new UnwatchedPartitionCache()
  private stale: StaleWorkspaces = 'all'
  private routedHostIds: readonly WorkspaceSessionPartitionId[] = []
  private routedListingToken: unknown = undefined
  private routesDirty = true
  private pendingRouteKeys = new Map<WorkspaceSessionPartitionId, Set<string> | 'whole'>()
  /** Keep routing failures separate so they cannot suppress later projection/listener errors. */
  private routingFailureLogged = false

  constructor(
    private readonly deps: {
      store: () => ProjectionStore | null
      homeHostId: (key: string) => WorkspaceSessionPartitionId | null
      /** Opaque token that changes whenever worktree listings change (e.g. twin-repo re-homes). */
      routeListingToken?: () => unknown
    }
  ) {}

  clear(): void {
    this.published.clear()
    this.forgetPartitions()
  }

  forgetPartitions(): void {
    this.partitions.clear()
    this.unwatched.clear(this.deps.store())
    this.stale = 'all'
    this.routedHostIds = []
    this.routedListingToken = undefined
    this.routesDirty = true
    this.pendingRouteKeys.clear()
  }

  invalidateRoutes(keys?: Iterable<string>): void {
    this.routesDirty ||= !scopedRoutesMatchPublished(
      this.routedHostIds,
      this.partitions,
      this.published,
      keys,
      (k, u) => this.homeOf(k, u)
    )
  }

  /** `workspaces` absent: any workspace of the partition may have changed. `refs`: share refs naming more written workspaces. */
  invalidate(
    hostId: WorkspaceSessionPartitionId | null,
    workspaces?: ReadonlySet<string>,
    refs?: ReadonlySet<string>
  ): void {
    if (hostId !== null) {
      const store = this.deps.store()
      const hostIds: readonly WorkspaceSessionPartitionId[] | undefined =
        store?.getWorkspaceSessionHostIds?.()
      if (store && hostIds && !hostIds.includes(hostId)) {
        this.unwatched.delete(hostId, store)
      }
    }
    if (hostId === null || this.stale === 'all') {
      this.stale = 'all'
      return
    }
    const pending = this.stale.get(hostId)
    const written = workspaces && this.withHolders(hostId, workspaces, refs)
    // Window-owned builds always reload whole partitions.
    if (!written || !ORCA_LAYOUT_OWNER_IS_MAIN || pending === 'whole') {
      this.stale.set(hostId, 'whole')
    } else {
      this.stale.set(hostId, new Set([...(pending ?? []), ...written]))
    }
  }

  /** Add the workspaces holding each ref as of the last load, which any later change to them reported; null when that load kept no refs. */
  private withHolders(
    hostId: WorkspaceSessionPartitionId,
    workspaces: ReadonlySet<string>,
    refs: ReadonlySet<string> | undefined
  ): ReadonlySet<string> | null {
    if (!refs?.size) {
      return workspaces
    }
    const byKey = this.partitions.get(hostId)?.load?.refs?.byKey
    if (!byKey) {
      return null
    }
    const written = new Set(workspaces)
    for (const ref of refs) {
      byKey.keysFor(ref).forEach((key) => written.add(key))
    }
    return written
  }

  /** Cache only for readers that invalidate on every write; null without a Store. */
  loaded(hostId: WorkspaceSessionPartitionId, keep: boolean): LoadedWorkspaceLayoutRead | null {
    if (keep) {
      return this.cachedPartition(hostId).loaded
    }
    const store = this.deps.store()
    const session = store?.getWorkspaceSession?.(hostId)
    if (!session) {
      return null
    }
    return this.unwatched.read({
      hostId,
      session,
      owner: store,
      views: store?.getHeldLayouts?.(hostId),
      bindingVersion: store?.getPtyBindingGenerationVersion?.(),
      context: () => runtimeLayoutLoadContext(store, hostId),
      loadFresh: () => this.loadPartition(hostId, false).loaded
    })
  }

  project(): Map<string, ProjectedLayout> {
    return this.projectChanged(false).published
  }

  /** Project dirty partitions; when `canTrustRouteCache` is true and only known keys reloaded on a single host, update only those keys. */
  projectChanged(canTrustRouteCache: boolean): {
    published: Map<string, ProjectedLayout>
    changedKeys: ReadonlySet<string> | null
  } {
    const store = this.deps.store()
    const hostIds = store?.getWorkspaceSessionHostIds?.() ?? []
    this.unwatched.pruneHosts(store, hostIds)
    const partitions = new Map(hostIds.map((hostId) => [hostId, this.cachedPartition(hostId)]))
    this.partitions = partitions
    const pending = this.pendingRouteKeys
    this.pendingRouteKeys = new Map()
    const listingToken = this.deps.routeListingToken?.()
    const canIncremental =
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      canTrustRouteCache &&
      !this.routesDirty &&
      listingToken === this.routedListingToken &&
      hostIds.length === 1 &&
      this.routedHostIds.length === 1 &&
      hostIds[0] === this.routedHostIds[0] &&
      this.published.size > 0 &&
      [...pending.values()].every((keys) => keys !== 'whole')
    if (canIncremental) {
      const hostId = hostIds[0]!
      const keys = pending.get(hostId)
      const changedKeys = new Set<string>()
      if (keys && keys !== 'whole' && keys.size > 0) {
        const partitionPublished = partitions.get(hostId)!.workspaces()
        const unroutable = new Set<string>()
        for (const key of keys) {
          changedKeys.add(key)
          const workspace = partitionPublished.get(key)
          if (this.homeOf(key, unroutable) === hostId && workspace) {
            this.published.set(key, workspace)
          } else if (!unroutable.has(key)) {
            this.published.delete(key)
          }
        }
      }
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        verifyIncrementalProjectionRoutes(this.published, () => this.route(partitions))
      }
      return { published: this.published, changedKeys }
    }
    this.published = this.route(partitions)
    this.routedHostIds = [...hostIds]
    this.routedListingToken = listingToken
    this.routesDirty = false
    return { published: this.published, changedKeys: null }
  }

  projectFresh(): Map<string, ProjectedLayout> {
    const hostIds = this.deps.store()?.getWorkspaceSessionHostIds?.() ?? []
    return this.route(new Map(hostIds.map((hostId) => [hostId, this.loadPartition(hostId, false)])))
  }

  private recordPendingRouteKeys(
    hostId: WorkspaceSessionPartitionId,
    keys: readonly string[] | 'whole'
  ): void {
    const existing = this.pendingRouteKeys.get(hostId)
    if (keys === 'whole' || existing === 'whole') {
      this.pendingRouteKeys.set(hostId, 'whole')
      return
    }
    this.pendingRouteKeys.set(hostId, new Set([...(existing ?? []), ...keys]))
  }

  private cachedPartition(hostId: WorkspaceSessionPartitionId): ProjectedPartition {
    if (this.stale === 'all') {
      const hostIds = this.deps.store()?.getWorkspaceSessionHostIds?.() ?? []
      this.stale = new Map(hostIds.map((id) => [id, 'whole' as const]))
      this.partitions.clear()
      this.pendingRouteKeys.clear()
      this.routesDirty = true
    }
    const pending = this.stale.get(hostId)
    const cached = this.partitions.get(hostId)
    if (cached && pending === undefined) {
      return cached
    }
    const reloaded =
      cached && pending && pending !== 'whole' ? this.reload(hostId, cached, pending) : null
    const next = reloaded ? reloaded.partition : this.loadPartition(hostId, true)
    this.recordPendingRouteKeys(hostId, reloaded ? reloaded.keys : 'whole')
    this.partitions.set(hostId, next)
    this.stale.delete(hostId)
    return next
  }

  private reload(
    hostId: WorkspaceSessionPartitionId,
    cached: ProjectedPartition,
    written: ReadonlySet<string>
  ): { partition: ProjectedPartition; keys: readonly string[] } | null {
    const store = this.deps.store()
    const session = store?.getWorkspaceSession?.(hostId)
    if (!cached.load || !session) {
      return null
    }
    const context = runtimeLayoutLoadContext(store, hostId)
    const reloaded = reloadWorkspaces(hostId, cached.load, session, written, context)
    if (!reloaded) {
      return null
    }
    const next = cached.reloaded(reloaded.load, reloaded.workspaces, reloaded.keys)
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      verifyPartialPartitionReload({
        hostId,
        session,
        context,
        reloaded: reloaded.load.loaded,
        published: next.cachedPublished(),
        written
      })
    }
    return { partition: next, keys: reloaded.keys }
  }

  /** `indexed` keeps what a later partial reload needs; one-off loads skip it. */
  private loadPartition(hostId: WorkspaceSessionPartitionId, indexed: boolean): ProjectedPartition {
    const store = this.deps.store()
    const session = store?.getWorkspaceSession?.(hostId)
    const context = session ? runtimeLayoutLoadContext(store, hostId) : null
    return new ProjectedPartition(
      hostId,
      !session || !context
        ? null
        : indexed
          ? loadWholePartition(hostId, session, context)
          : { loaded: loadWorkspaceLayoutWithoutReport(hostId, session, context) }
    )
  }

  private route(
    partitions: Map<WorkspaceSessionPartitionId, ProjectedPartition>
  ): Map<string, ProjectedLayout> {
    const projected = new Map<string, ProjectedLayout>()
    const unroutable = new Set<string>()
    for (const [hostId, partition] of partitions) {
      for (const [key, workspace] of partition.workspaces()) {
        // Publish only the owning partition's copy.
        if (this.homeOf(key, unroutable) === hostId) {
          projected.set(key, workspace)
        }
      }
    }
    for (const key of unroutable) {
      const kept = this.published.get(key)
      // Retain the last publication: a removed frame would drop the window's tabs.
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
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        throw error
      }
      unroutable.add(key)
      if (!this.routingFailureLogged) {
        this.routingFailureLogged = true
        console.warn('[workspace-layout] layout stream routing failed:', error)
      }
      return null
    }
  }
}
