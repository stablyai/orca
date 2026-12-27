// Lazy graph + ComposedGraphDelta construction for IncrementalMainSurfaceComposer.

import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceLeafOrderScope } from '../identity/leaf-record-patch'
import type { WorkspaceTabOrderScope } from '../identity/synced-tab-equality'
import type { BoundTerminal, MainTerminalSurfaces } from './terminal-surface-index'
import type { MainSurfacesDelta } from './terminal-surface-splice'
import { composeMainTerminalSurfaces } from './main-terminal-surface-compose'

type MountedLeaf = NonNullable<RuntimeSyncWindowGraph['mountedLeaves']>[number]
type ComposedLeaf = RuntimeSyncWindowGraph['leaves'][number]
type BoundLeaf = MainTerminalSurfaces['leaves'][number]

export type ComposedGraphDelta = {
  fromToken: symbol | null
  toToken: symbol
  incremental: boolean
  mainWorktreeIds: ReadonlySet<string>
  removedTabIds: readonly string[]
  upsertTabs: readonly RuntimeSyncedTab[]
  removedLeafKeys: readonly string[]
  upsertLeaves: readonly RuntimeSyncedLeaf[]
  tabsOrderChanged: boolean
  leavesOrderChanged: boolean
  canonicalTabs: readonly RuntimeSyncedTab[]
  canonicalLeaves: readonly BoundLeaf[]
  getCanonicalTabs: () => readonly RuntimeSyncedTab[]
  getCanonicalLeaves: () => readonly BoundLeaf[]
  singleWorkspaceTabScope?: WorkspaceTabOrderScope
  singleWorkspaceLeafScope?: WorkspaceLeafOrderScope
  boundComposedLeaves: ReadonlyMap<string, RuntimeSyncedLeaf>
  getComposedLeaf: (leafKey: string) => RuntimeSyncedLeaf | undefined
}

const EMPTY_COMPOSED_LEAVES: ComposedLeaf[] = []

export function setOptionalMapEntry<T>(map: Map<string, T>, key: string, value: T | null): void {
  if (value !== null) {
    map.set(key, value)
  } else {
    map.delete(key)
  }
}

export function addReverseSetEntry(
  index: Map<string, Set<string>>,
  key: string,
  value: string
): void {
  let set = index.get(key)
  if (!set) {
    set = new Set()
    index.set(key, set)
  }
  set.add(value)
}

export function removeReverseSetEntry(
  index: Map<string, Set<string>>,
  key: string,
  value: string
): void {
  const set = index.get(key)
  if (!set) {
    return
  }
  set.delete(value)
  if (set.size === 0) {
    index.delete(key)
  }
}

export function collectMountedChanges(
  mounted: ReadonlyMap<string, MountedLeaf>,
  previous: ReadonlyMap<string, MountedLeaf>,
  out: Set<string>
): void {
  for (const [key, shown] of mounted) {
    if (previous.get(key) !== shown) {
      out.add(key)
    }
  }
  for (const key of previous.keys()) {
    if (!mounted.has(key)) {
      out.add(key)
    }
  }
}

/** Build an incremental composed graph whose tabs/leaves arrays materialize lazily only if read. */
export function buildIncrementalComposedGraph(args: {
  graph: RuntimeSyncWindowGraph
  main: MainTerminalSurfaces
  surfaceDelta: MainSurfacesDelta | null
  fromToken: symbol
  toToken: symbol
  isCurrentEpoch: () => boolean
  composedByKey: ReadonlyMap<string, ComposedLeaf>
  boundComposedLeaves: ReadonlyMap<string, ComposedLeaf>
  registered: (ptyId: string) => BoundTerminal | null
  exited: (ptyId: string) => boolean
  mountedSnapshot: ReadonlyMap<string, MountedLeaf>
  removedTabIds: readonly string[]
  upsertTabs: readonly RuntimeSyncedTab[]
  removedLeafKeys: readonly string[]
  upsertLeaves: readonly ComposedLeaf[]
  tabsOrderChanged: boolean
  leavesOrderChanged: boolean
}): { result: RuntimeSyncWindowGraph; delta: ComposedGraphDelta } {
  const {
    graph,
    main,
    surfaceDelta,
    fromToken,
    toToken,
    isCurrentEpoch,
    composedByKey,
    boundComposedLeaves,
    registered,
    exited,
    mountedSnapshot,
    removedTabIds,
    upsertTabs,
    removedLeafKeys,
    upsertLeaves,
    tabsOrderChanged,
    leavesOrderChanged
  } = args
  const result: RuntimeSyncWindowGraph = {
    ...graph,
    tabs: [],
    leaves: EMPTY_COMPOSED_LEAVES
  }
  let materializedTabs: RuntimeSyncedTab[] | null = null
  Object.defineProperty(result, 'tabs', {
    enumerable: true,
    configurable: true,
    get: () => {
      if (materializedTabs === null) {
        materializedTabs = [...main.tabs]
      }
      return materializedTabs
    }
  })
  let materializedLeaves: ComposedLeaf[] | null = null
  Object.defineProperty(result, 'leaves', {
    enumerable: true,
    configurable: true,
    get: () => {
      if (materializedLeaves === null) {
        materializedLeaves = isCurrentEpoch()
          ? main.leaves.map((bound) => composedByKey.get(`${bound.tabId}::${bound.leafId}`)!)
          : composeMainTerminalSurfaces(graph, main, registered, exited, mountedSnapshot).leaves
      }
      return materializedLeaves
    }
  })
  const changedWorktreeId = surfaceDelta?.changedWorktreeId ?? null
  const singleWorkspaceTabScope: WorkspaceTabOrderScope | undefined =
    tabsOrderChanged && changedWorktreeId !== null
      ? {
          worktreeId: changedWorktreeId,
          orderedTabIds: surfaceDelta!.addedTabs.map((tab) => tab.tabId)
        }
      : undefined
  const singleWorkspaceLeafScope: WorkspaceLeafOrderScope | undefined =
    leavesOrderChanged && changedWorktreeId !== null
      ? {
          worktreeId: changedWorktreeId,
          orderedKeys: surfaceDelta!.addedLeaves.map((leaf) => `${leaf.tabId}::${leaf.leafId}`)
        }
      : undefined
  const delta: ComposedGraphDelta = {
    fromToken,
    toToken,
    incremental: true,
    mainWorktreeIds: main.worktreeIds,
    removedTabIds,
    upsertTabs,
    removedLeafKeys,
    upsertLeaves,
    tabsOrderChanged,
    leavesOrderChanged,
    canonicalTabs: [],
    canonicalLeaves: [],
    getCanonicalTabs: () => main.tabs,
    getCanonicalLeaves: () => main.leaves,
    singleWorkspaceTabScope,
    singleWorkspaceLeafScope,
    boundComposedLeaves,
    getComposedLeaf: (leafKey) => composedByKey.get(leafKey)
  }
  Object.defineProperty(delta, 'canonicalTabs', {
    enumerable: true,
    configurable: true,
    get: () => main.tabs
  })
  Object.defineProperty(delta, 'canonicalLeaves', {
    enumerable: true,
    configurable: true,
    get: () => main.leaves
  })
  return { result, delta }
}
