// Per-partition projected layout wrapper and runtime load context for WorkspaceLayoutProjection.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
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
import { loadWorkspaceLayoutParts } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { seedSavedPartitionRead } from './saved-partition-layout-cache'
import { loadWholePartition, type PartitionLoad } from './workspace-layout-partition-reload'

export type ProjectedLayout = { layout: PublishedWorkspaceLayout; json: string }

/** Carry binding generations on leaves and in-memory editor views on workspaces. */
export function runtimeLayoutLoadContext(
  store: Pick<RuntimeStore, 'getPtyBindingGeneration' | 'getHeldLayouts'> | null,
  hostId: ExecutionHostId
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

function publish(workspace: WorkspaceLayout, hostId: ExecutionHostId): ProjectedLayout {
  const layout = publishWorkspaceLayout(workspace, hostId)
  let cachedJson: string | undefined
  return {
    layout,
    get json(): string {
      return (cachedJson ??= stableJson(layout))
    }
  }
}

export class ProjectedPartition {
  constructor(
    private readonly hostId: ExecutionHostId,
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
  routedHostIds: readonly ExecutionHostId[],
  partitions: ReadonlyMap<ExecutionHostId, ProjectedPartition>,
  published: ReadonlyMap<string, ProjectedLayout>,
  keys: Iterable<string> | undefined,
  homeOf: (key: string, unroutable: Set<string>) => ExecutionHostId | null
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

/** Load one host partition and seed the saved-partition cache when the runtime context matches it. */
export function loadProjectedPartition(
  store: Pick<
    RuntimeStore,
    | 'getWorkspaceSession'
    | 'getPtyBindingGeneration'
    | 'getPtyBindingGenerationVersion'
    | 'getHeldLayouts'
  > | null,
  hostId: ExecutionHostId,
  indexed: boolean
): ProjectedPartition {
  const session = store?.getWorkspaceSession?.(hostId)
  if (!session) {
    return new ProjectedPartition(hostId, null)
  }
  const views = store?.getHeldLayouts?.(hostId)
  const bindingVersion = store?.getPtyBindingGenerationVersion?.()
  const matchesSavedContext =
    ORCA_LAYOUT_OWNER_IS_MAIN && (!views || Object.keys(views).length === 0) && bindingVersion === 0
  const context = runtimeLayoutLoadContext(store, hostId)
  const load: PartitionLoad = indexed
    ? loadWholePartition(hostId, session, context)
    : (() => {
        const { loaded, prunedTransientTabs } = loadWorkspaceLayoutParts(hostId, session, context)
        return { loaded, prunedTransientTabs }
      })()
  if (matchesSavedContext && load.refs && !load.prunedTransientTabs) {
    seedSavedPartitionRead(hostId, session, load, store)
  }
  return new ProjectedPartition(hostId, load)
}
