// Per-partition projected layout wrapper over the shared saved-partition cache and thin runtime overlay.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type {
  LoadedWorkspaceLayoutRead,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  heldLayoutLoadContext,
  type PartitionHeldLayout
} from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { PartitionLoad } from './workspace-layout-partition-reload'
import type { PartitionOverlay } from './workspace-layout-runtime-overlay'
import {
  hasProjectedPartitionWorkspace,
  readProjectedPartitionWorkspace,
  type WorkspacePartitionRead
} from './projected-partition-workspace-read'

/** Carry binding generations on leaves and in-memory editor views on workspaces. */
export function runtimeLayoutLoadContext(
  store: Pick<RuntimeStore, 'getPtyBindingGeneration' | 'getHeldLayouts'> | null,
  hostId: WorkspaceSessionPartitionId
): WorkspaceLayoutLoadContext {
  // Window-owned builds retain name-based loading without views or generations.
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !store) {
    return nameBasedLoadContext()
  }
  const generationOf = store.getPtyBindingGeneration
  const views = store.getHeldLayouts?.(hostId)
  return {
    ...nameBasedLoadContext(),
    ...(generationOf
      ? { ptyGenerationOf: (leafId: string) => generationOf.call(store, hostId, leafId) }
      : {}),
    // No saved views still means known-empty views.
    ...(store.getHeldLayouts ? heldLayoutLoadContext(views) : {})
  }
}

export type ProjectedLayout = { layout: PublishedWorkspaceLayout }

export type ProjectionStore = Pick<
  RuntimeStore,
  | 'getWorkspaceSession'
  | 'getWorkspaceSessionHostIds'
  | 'getPtyBindingGeneration'
  | 'getPtyBindingGenerations'
  | 'getPtyBindingGenerationVersion'
  | 'getHeldLayouts'
> &
  Partial<Pick<RuntimeStore, 'getAllWorkspaceSessionPartitionIds'>>

export function publishProjectedLayout(
  workspace: WorkspaceLayout,
  hostId: WorkspaceSessionPartitionId
): ProjectedLayout {
  return { layout: publishWorkspaceLayout(workspace, hostId) }
}

export type PreviousOverlayDelta = {
  loaded: LoadedWorkspaceLayoutRead
  changedKeys: readonly string[] | null
}

export class ProjectedPartition {
  private materialized: LoadedWorkspaceLayoutRead | null = null
  private workspaceReads: Map<string, WorkspacePartitionRead> | null = null

  constructor(
    private readonly hostId: WorkspaceSessionPartitionId,
    readonly session: WorkspaceSessionState | null,
    readonly baseLoad: PartitionLoad | null,
    readonly overlay: PartitionOverlay | null,
    readonly bindingVersion: number | undefined = undefined,
    readonly held: PartitionHeldLayout | undefined = undefined,
    private published: Map<string, ProjectedLayout> | null = null,
    private readonly previousDelta?: PreviousOverlayDelta
  ) {}

  matchesRuntime(
    session: WorkspaceSessionState,
    bindingVersion: number | undefined,
    held: PartitionHeldLayout | undefined
  ): boolean {
    return this.session === session && this.bindingVersion === bindingVersion && this.held === held
  }

  /** Already-materialized overlaid read, without forcing lazy materialization. */
  cachedLoaded(): LoadedWorkspaceLayoutRead | null {
    return this.materialized
  }

  /** Test-only oracle read without warming `cachedLoaded()`. */
  loadedForOracle(): LoadedWorkspaceLayoutRead | null {
    return (
      this.materialized ??
      (this.overlay
        ? this.overlay.materializeLoaded(this.previousDelta)
        : (this.baseLoad?.loaded ?? null))
    )
  }

  /** Carried delta from the last materialized read when this partition has not materialized yet. */
  previousDeltaOf(): PreviousOverlayDelta | undefined {
    return this.previousDelta
  }

  get loaded(): LoadedWorkspaceLayoutRead | null {
    if (this.materialized) {
      return this.materialized
    }
    if (!this.overlay) {
      return this.baseLoad?.loaded ?? null
    }
    this.materialized = this.overlay.materializeLoaded(this.previousDelta)
    return this.materialized
  }

  hasWorkspace(key: string): boolean {
    return hasProjectedPartitionWorkspace({
      materialized: this.materialized,
      overlay: this.overlay,
      baseLoad: this.baseLoad,
      key
    })
  }

  workspaceReadOf(key: string): WorkspacePartitionRead {
    const cached = !this.materialized ? this.workspaceReads?.get(key) : undefined
    if (cached) {
      return cached
    }
    const result = readProjectedPartitionWorkspace({
      session: this.session,
      baseLoad: this.baseLoad,
      overlay: this.overlay,
      materialized: this.materialized,
      materialize: () => this.loaded,
      key
    })
    if (!this.materialized && !this.overlay?.fallbackLoaded && this.session && this.baseLoad) {
      ;(this.workspaceReads ??= new Map()).set(key, result)
    }
    return result
  }

  /** Includes stray copies of workspaces owned by other partitions. */
  workspaces(): Map<string, ProjectedLayout> {
    if (!this.published) {
      this.published = new Map()
      if (this.overlay?.fallbackLoaded) {
        for (const [key, workspace] of Object.entries(
          this.overlay.fallbackLoaded.layout.workspaces
        )) {
          this.published.set(key, publishProjectedLayout(workspace, this.hostId))
        }
      } else {
        const baseWorkspaces = this.baseLoad?.loaded.layout.workspaces ?? {}
        for (const [key, baseWs] of Object.entries(baseWorkspaces)) {
          const workspace = this.overlay
            ? (this.overlay.overlayWorkspace(key, baseWs) ?? baseWs)
            : baseWs
          this.published.set(key, publishProjectedLayout(workspace, this.hostId))
        }
        for (const key of this.overlay?.loneEmptyGroupKeys ?? []) {
          const workspace = this.overlay!.overlayWorkspace(key)
          if (workspace) {
            this.published.set(key, publishProjectedLayout(workspace, this.hostId))
          }
        }
      }
    }
    return this.published
  }

  /** Republish only the changed workspaces without forcing full partition map materialization. */
  updated(args: {
    session: WorkspaceSessionState
    baseLoad: PartitionLoad
    overlay: PartitionOverlay
    bindingVersion: number | undefined
    held: PartitionHeldLayout | undefined
    dirtyKeys: readonly string[]
    baseWorkspaces?: ReadonlyMap<string, WorkspaceLayout>
    previousDelta?: PreviousOverlayDelta
  }): ProjectedPartition {
    const {
      session,
      baseLoad,
      overlay,
      bindingVersion,
      held,
      dirtyKeys,
      baseWorkspaces,
      previousDelta
    } = args
    if (!this.published || dirtyKeys.length === 0) {
      return new ProjectedPartition(
        this.hostId,
        session,
        baseLoad,
        overlay,
        bindingVersion,
        held,
        this.published,
        previousDelta
      )
    }
    // Mutate in place: this partition is immediately replaced by the returned one.
    const published = this.published
    for (const key of dirtyKeys) {
      const workspace = overlay.overlayWorkspace(key, baseWorkspaces?.get(key))
      if (workspace) {
        published.set(key, publishProjectedLayout(workspace, this.hostId))
      } else {
        published.delete(key)
      }
    }
    return new ProjectedPartition(
      this.hostId,
      session,
      baseLoad,
      overlay,
      bindingVersion,
      held,
      published,
      previousDelta
    )
  }

  /** Already-built published map, without forcing lazy publication. */
  cachedPublished(): ReadonlyMap<string, ProjectedLayout> | null {
    return this.published
  }
}

/** True when every workspace in `keys` still has the same owning partition and published layout across all routed hosts. */
export function scopedRoutesMatchPublished(
  routedHostIds: readonly WorkspaceSessionPartitionId[],
  partitions: ReadonlyMap<WorkspaceSessionPartitionId, ProjectedPartition>,
  published: ReadonlyMap<string, ProjectedLayout>,
  keys: Iterable<string> | undefined,
  homeOf: (key: string, unroutable: Set<string>) => WorkspaceSessionPartitionId | null
): boolean {
  if (!keys || routedHostIds.length === 0) {
    return false
  }
  const publishedByHost = new Map<
    WorkspaceSessionPartitionId,
    ReadonlyMap<string, ProjectedLayout>
  >()
  for (const hostId of routedHostIds) {
    const partitionPublished = partitions.get(hostId)?.cachedPublished()
    if (!partitionPublished) {
      return false
    }
    publishedByHost.set(hostId, partitionPublished)
  }
  const unroutable = new Set<string>()
  for (const key of keys) {
    const home = homeOf(key, unroutable)
    if (unroutable.has(key)) {
      return false
    }
    const expected = home ? publishedByHost.get(home)?.get(key) : undefined
    if (published.get(key) !== expected) {
      return false
    }
  }
  return true
}
/** Independent full-recompute projection for the layout stream oracle; never reads any cache. */
export function projectFreshStorePartitions(
  store: ProjectionStore | null,
  previousPublished: ReadonlyMap<string, ProjectedLayout>,
  homeOf: (key: string, unroutable: Set<string>) => WorkspaceSessionPartitionId | null,
  isExcludedPartition?: (hostId: WorkspaceSessionPartitionId) => boolean
): Map<string, ProjectedLayout> {
  const allHostIds = store?.getWorkspaceSessionHostIds?.() ?? []
  const hostIds = isExcludedPartition
    ? allHostIds.filter((hostId) => !isExcludedPartition(hostId))
    : allHostIds
  const projected = new Map<string, ProjectedLayout>()
  const unroutable = new Set<string>()
  for (const hostId of hostIds) {
    const session = store?.getWorkspaceSession?.(hostId)
    if (!session) {
      continue
    }
    const loaded = loadWorkspaceLayoutWithoutReport(
      hostId,
      session,
      runtimeLayoutLoadContext(store, hostId)
    )
    for (const [key, workspace] of Object.entries(loaded.layout.workspaces)) {
      if (homeOf(key, unroutable) === hostId) {
        projected.set(key, publishProjectedLayout(workspace, hostId))
      }
    }
  }
  for (const key of unroutable) {
    const kept = previousPublished.get(key)
    if (kept && !projected.has(key)) {
      projected.set(key, kept)
    }
  }
  return projected
}
