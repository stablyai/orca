// Per-partition projected layout wrapper and runtime load context for WorkspaceLayoutProjection.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { stableJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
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
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { heldLayoutLoadContext } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import type { PartitionLoad } from './workspace-layout-partition-reload'

export type ProjectedLayout = { layout: PublishedWorkspaceLayout; json: string }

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

function publish(workspace: WorkspaceLayout, hostId: WorkspaceSessionPartitionId): ProjectedLayout {
  const layout = publishWorkspaceLayout(workspace, hostId)
  return { layout, json: stableJson(layout) }
}

export class ProjectedPartition {
  constructor(
    private readonly hostId: WorkspaceSessionPartitionId,
    readonly load: PartitionLoad | null,
    private published: Map<string, ProjectedLayout> | null = null
  ) {}

  get loaded(): LoadedWorkspaceLayoutRead | null {
    return this.load?.loaded ?? null
  }

  /** Includes stray copies of workspaces owned by other partitions. */
  workspaces(): Map<string, ProjectedLayout> {
    if (!this.published) {
      this.published = new Map()
      for (const [key, workspace] of Object.entries(this.loaded?.layout.workspaces ?? {})) {
        this.published.set(key, publish(workspace, this.hostId))
      }
    }
    return this.published
  }

  /** Republish only the reloaded workspaces without forcing full partition map materialization. */
  reloaded(
    load: PartitionLoad,
    workspaces: ReadonlyMap<string, WorkspaceLayout>,
    keys: readonly string[]
  ): ProjectedPartition {
    if (!this.published || keys.length === 0) {
      return new ProjectedPartition(this.hostId, load, this.published)
    }
    // Mutate in place: this partition is immediately replaced by the returned one.
    const published = this.published
    for (const key of keys) {
      const workspace = workspaces.get(key) ?? load.loaded.layout.workspaces[key]!
      published.set(key, publish(workspace, this.hostId))
    }
    return new ProjectedPartition(this.hostId, load, published)
  }

  /** Already-built published map, without forcing lazy publication. */
  cachedPublished(): ReadonlyMap<string, ProjectedLayout> | null {
    return this.published
  }
}

/** True when every workspace in `keys` still has the same ownership as currently published on the sole routed host. */
export function scopedRoutesMatchPublished(
  routedHostIds: readonly WorkspaceSessionPartitionId[],
  partitions: ReadonlyMap<WorkspaceSessionPartitionId, ProjectedPartition>,
  published: ReadonlyMap<string, ProjectedLayout>,
  keys: Iterable<string> | undefined,
  homeOf: (key: string, unroutable: Set<string>) => WorkspaceSessionPartitionId | null
): boolean {
  if (!keys || routedHostIds.length !== 1) {
    return false
  }
  const hostId = routedHostIds[0]!
  const partitionPublished = partitions.get(hostId)?.cachedPublished()
  if (!partitionPublished) {
    return false
  }
  const unroutable = new Set<string>()
  for (const key of keys) {
    const home = homeOf(key, unroutable)
    if (
      unroutable.has(key) ||
      published.has(key) !== (home === hostId && partitionPublished.has(key))
    ) {
      return false
    }
  }
  return true
}
