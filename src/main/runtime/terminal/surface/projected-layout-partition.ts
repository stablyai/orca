// Per-partition projected layout wrapper and runtime load context for WorkspaceLayoutProjection.

import { savedWorkspaceCatalog } from '../../../persistence/profile-save-domains'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  BrowserTabLiveState,
  EditorDraft
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { stableJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type {
  LoadedWorkspaceLayoutRead,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishEditorDrafts,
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

export function recordPendingRouteKeys(
  pending: Map<ExecutionHostId, Set<string> | 'whole'>,
  hostId: ExecutionHostId,
  keys: readonly string[] | 'whole'
): void {
  const existing = pending.get(hostId)
  if (keys === 'whole' || existing === 'whole') {
    pending.set(hostId, 'whole')
    return
  }
  const target = existing ?? new Set<string>()
  keys.forEach((key) => target.add(key))
  pending.set(hostId, target)
}

export type WorkspaceBrowserHydration = {
  readonly browserTabStates?: Record<string, BrowserTabLiveState>
  readonly browserPagesByWorkspace?: Record<string, PersistedBrowserPage[]>
}

export function readPartitionBrowserHydration(
  loaded: LoadedWorkspaceLayoutRead | null | undefined,
  key: string,
  session?: WorkspaceSessionState | null
): WorkspaceBrowserHydration | undefined {
  const tabs = loaded?.layout.workspaces[key]?.browserTabs
  if (!loaded || !tabs || tabs.length === 0) {
    return undefined
  }
  const storedTabs = loaded.facts.browserTabs[key]
  const storedPages = session?.browserPagesByWorkspace
  let browserTabStates: Record<string, BrowserTabLiveState> | undefined
  let browserPagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
  for (const tab of tabs) {
    const tabState = storedTabs?.[tab.id]
    if (tabState) {
      browserTabStates ??= {}
      browserTabStates[tab.id] = tabState
    }
    const pages = storedPages?.[tab.id]
    if (pages && pages.length > 0) {
      browserPagesByWorkspace ??= {}
      browserPagesByWorkspace[tab.id] = pages
    }
  }
  if (!browserTabStates && !browserPagesByWorkspace) {
    return undefined
  }
  return {
    ...(browserTabStates ? { browserTabStates } : {}),
    ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {})
  }
}

export type StreamBrowserHydrationSource = {
  readonly projection: {
    loaded: (hostId: ExecutionHostId, cached: boolean) => LoadedWorkspaceLayoutRead | null
  }
  readonly store: () => Pick<RuntimeStore, 'getWorkspaceSession'> | null
}

export function createStreamBrowserHydrationReader(
  source: StreamBrowserHydrationSource | undefined,
  homeHostId: (key: string) => ExecutionHostId | null
): ((key: string) => WorkspaceBrowserHydration | undefined) | undefined {
  if (!source) {
    return undefined
  }
  return (key) => {
    let home: ExecutionHostId | null = null
    try {
      home = homeHostId(key)
    } catch {
      return undefined
    }
    if (!home) {
      return undefined
    }
    return readPartitionBrowserHydration(
      source.projection.loaded(home, true),
      key,
      source.store()?.getWorkspaceSession?.(home)
    )
  }
}

export function readPartitionEditorDrafts(
  partition: ProjectedPartition | undefined,
  key: string
): Record<string, EditorDraft> | undefined {
  const loaded = partition?.loaded
  const workspace = loaded?.layout.workspaces[key]
  if (!loaded || !workspace) {
    return undefined
  }
  return publishEditorDrafts(workspace.editorFiles, loaded.desktopView.editorDrafts[key])
}

export function addDirtyPartition(
  dirty: Set<ExecutionHostId> | 'all' | null,
  hostId: ExecutionHostId | null
): Set<ExecutionHostId> | 'all' {
  if (hostId === null || dirty === 'all') {
    return 'all'
  }
  return new Set([...(dirty ?? []), hostId])
}

export function watchWorkspaceLayoutStore(
  store: Pick<
    RuntimeStore,
    'onWorkspaceSessionWritten' | 'onWorkspaceSessionOperationEnded' | 'onStateWritten'
  > | null,
  callbacks: {
    onWritten: (
      hostId: ExecutionHostId | null,
      workspaces?: ReadonlySet<string>,
      refs?: ReadonlySet<string>
    ) => void
    onOperationEnded: () => void
    onCatalogWritten: () => void
  }
): { stop: (() => void) | null; hasStateWatcher: boolean } {
  const stopWrites = store?.onWorkspaceSessionWritten?.(callbacks.onWritten)
  // Switch point: a window-owned build publishes when the writes' task ends, as before.
  const stopOperations = ORCA_LAYOUT_OWNER_IS_MAIN
    ? store?.onWorkspaceSessionOperationEnded?.(callbacks.onOperationEnded)
    : undefined
  const stopState = ORCA_LAYOUT_OWNER_IS_MAIN
    ? store?.onStateWritten?.((domains) => {
        if (savedWorkspaceCatalog(domains)) {
          callbacks.onCatalogWritten()
        }
      })
    : undefined
  const stop =
    stopWrites || stopOperations || stopState
      ? () => {
          stopWrites?.()
          stopOperations?.()
          stopState?.()
        }
      : null
  return { stop, hasStateWatcher: stopState !== undefined }
}
