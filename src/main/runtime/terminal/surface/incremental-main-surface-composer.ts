// Maintains composed main-owned leaves incrementally across layout edits and mount/PTY changes.

import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { BoundTerminal, MainTerminalSurfaces } from './terminal-surface-index'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { surfaceDeltaBetween, type MainSurfacesDelta } from './terminal-surface-incremental'
import {
  collectSurfaceDeltaKeys,
  composeMainTerminalSurfaces,
  composeSingleMainLeaf,
  filterNonMainLeaves,
  filterNonMainTabs,
  resolveMountedLeavesMap
} from './main-terminal-surface-compose'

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
  boundComposedLeaves: ReadonlyMap<string, RuntimeSyncedLeaf>
  getComposedLeaf: (leafKey: string) => RuntimeSyncedLeaf | undefined
}

const composedGraphDeltas = new WeakMap<RuntimeSyncWindowGraph, ComposedGraphDelta>()

export function composedGraphDeltaOf(graph: RuntimeSyncWindowGraph): ComposedGraphDelta | null {
  return composedGraphDeltas.get(graph) ?? null
}

function setOptionalEntry<T>(map: Map<string, T>, key: string, value: T | null): void {
  if (value !== null) {
    map.set(key, value)
  } else {
    map.delete(key)
  }
}

function collectMountedChanges(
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

const EMPTY_COMPOSED_LEAVES: ComposedLeaf[] = []

export class IncrementalMainSurfaceComposer {
  private lastMain: MainTerminalSurfaces | null = null
  private lastToken: symbol | null = null
  private composeEpoch = 0
  private readonly boundByKey = new Map<string, BoundLeaf>()
  private readonly boundWithPtyByKey = new Map<string, BoundLeaf>()
  private readonly composedByKey = new Map<string, ComposedLeaf>()
  private readonly boundComposedLeaves = new Map<string, ComposedLeaf>()
  private lastMountedSnapshot = new Map<string, MountedLeaf>()

  reset(): void {
    this.lastMain = null
    this.lastToken = null
    this.composeEpoch += 1
    this.boundByKey.clear()
    this.boundWithPtyByKey.clear()
    this.composedByKey.clear()
    this.boundComposedLeaves.clear()
    this.lastMountedSnapshot.clear()
  }

  compose(
    graph: RuntimeSyncWindowGraph,
    main: MainTerminalSurfaces,
    registered: (ptyId: string) => BoundTerminal | null,
    exited: (ptyId: string) => boolean,
    mountedByKey?: ReadonlyMap<string, MountedLeaf>
  ): RuntimeSyncWindowGraph {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return composeMainTerminalSurfaces(graph, main, registered, exited, mountedByKey)
    }
    const nonMainTabs = filterNonMainTabs(graph.tabs, main.worktreeIds)
    const nonMainLeaves = filterNonMainLeaves(graph.leaves, main.worktreeIds)
    const mounted = resolveMountedLeavesMap(graph, mountedByKey)
    const surfaceDelta =
      this.lastMain !== null && this.lastMain !== main
        ? surfaceDeltaBetween(this.lastMain, main)
        : null
    if (
      this.lastToken !== null &&
      this.lastMain !== null &&
      nonMainTabs.length === 0 &&
      nonMainLeaves.length === 0 &&
      (main === this.lastMain || surfaceDelta !== null)
    ) {
      const incremental = this.composeIncremental(
        graph,
        main,
        surfaceDelta,
        registered,
        exited,
        mounted
      )
      if (incremental !== null) {
        return incremental
      }
    }
    return this.composeFull(graph, main, nonMainTabs, nonMainLeaves, registered, exited, mounted)
  }

  private composeFull(
    graph: RuntimeSyncWindowGraph,
    main: MainTerminalSurfaces,
    nonMainTabs: RuntimeSyncWindowGraph['tabs'],
    nonMainLeaves: RuntimeSyncWindowGraph['leaves'],
    registered: (ptyId: string) => BoundTerminal | null,
    exited: (ptyId: string) => boolean,
    mounted: ReadonlyMap<string, MountedLeaf>
  ): RuntimeSyncWindowGraph {
    this.reset()
    const result = composeMainTerminalSurfaces(graph, main, registered, exited, mounted)
    if (nonMainTabs.length > 0 || nonMainLeaves.length > 0) {
      return result
    }
    for (let i = 0; i < main.leaves.length; i++) {
      const bound = main.leaves[i]!
      const key = `${bound.tabId}::${bound.leafId}`
      if (this.boundByKey.has(key)) {
        this.reset()
        return result
      }
      const composed = result.leaves[i]!
      this.boundByKey.set(key, bound)
      if (bound.ptyId !== null) {
        this.boundWithPtyByKey.set(key, bound)
      }
      this.composedByKey.set(key, composed)
      if (composed.ptyId !== null) {
        this.boundComposedLeaves.set(key, composed)
      }
    }
    const token = Symbol('composed-graph')
    this.lastMain = main
    this.lastToken = token
    this.lastMountedSnapshot = new Map(mounted)
    composedGraphDeltas.set(result, {
      fromToken: null,
      toToken: token,
      incremental: false,
      mainWorktreeIds: main.worktreeIds,
      removedTabIds: [],
      upsertTabs: [],
      removedLeafKeys: [],
      upsertLeaves: [],
      tabsOrderChanged: false,
      leavesOrderChanged: false,
      canonicalTabs: main.tabs,
      canonicalLeaves: main.leaves,
      boundComposedLeaves: this.boundComposedLeaves,
      getComposedLeaf: (leafKey) => this.composedByKey.get(leafKey)
    })
    return result
  }

  private composeIncremental(
    graph: RuntimeSyncWindowGraph,
    main: MainTerminalSurfaces,
    surfaceDelta: MainSurfacesDelta | null,
    registered: (ptyId: string) => BoundTerminal | null,
    exited: (ptyId: string) => boolean,
    mounted: ReadonlyMap<string, MountedLeaf>
  ): RuntimeSyncWindowGraph | null {
    let removedTabIds: string[] = []
    let upsertTabs: readonly RuntimeSyncedTab[] = []
    let removedLeafKeys: string[] = []
    let tabsOrderChanged = false
    let leavesOrderChanged = false
    const candidateLeafKeys = new Set<string>(this.boundWithPtyByKey.keys())

    if (surfaceDelta) {
      const parsed = collectSurfaceDeltaKeys(surfaceDelta)
      if (!parsed) {
        return null
      }
      ;({ removedTabIds, upsertTabs, removedLeafKeys, tabsOrderChanged, leavesOrderChanged } =
        parsed)
      for (const key of removedLeafKeys) {
        this.boundByKey.delete(key)
        this.boundWithPtyByKey.delete(key)
        this.composedByKey.delete(key)
        this.boundComposedLeaves.delete(key)
        candidateLeafKeys.delete(key)
      }
      for (const leaf of surfaceDelta.addedLeaves) {
        const key = `${leaf.tabId}::${leaf.leafId}`
        this.boundByKey.set(key, leaf)
        setOptionalEntry(this.boundWithPtyByKey, key, leaf.ptyId !== null ? leaf : null)
        candidateLeafKeys.add(key)
      }
    }
    collectMountedChanges(mounted, this.lastMountedSnapshot, candidateLeafKeys)

    const verifyOracle =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      main.leaves.length <= 256 &&
      isMainLayoutCacheOracleEnabled()
    const upsertLeaves: ComposedLeaf[] = []
    for (const key of candidateLeafKeys) {
      const bound = this.boundByKey.get(key)
      if (!bound) {
        continue
      }
      const next = composeSingleMainLeaf(
        bound,
        main.paneFacts,
        registered,
        exited,
        mounted.get(key),
        verifyOracle
      )
      if (this.composedByKey.get(key) !== next) {
        this.composedByKey.set(key, next)
        setOptionalEntry(this.boundComposedLeaves, key, next.ptyId !== null ? next : null)
        upsertLeaves.push(next)
      }
    }

    const fromToken = this.lastToken!
    const toToken = Symbol('composed-graph')
    const myEpoch = ++this.composeEpoch
    const mountedSnapshot = new Map(mounted)
    this.lastMain = main
    this.lastToken = toToken
    this.lastMountedSnapshot = mountedSnapshot

    const result: RuntimeSyncWindowGraph = {
      ...graph,
      tabs: [...main.tabs],
      leaves: EMPTY_COMPOSED_LEAVES
    }
    let materializedLeaves: ComposedLeaf[] | null = null
    Object.defineProperty(result, 'leaves', {
      enumerable: true,
      configurable: true,
      get: () => {
        if (materializedLeaves === null) {
          materializedLeaves =
            this.composeEpoch === myEpoch
              ? main.leaves.map((bound) =>
                  this.composedByKey.get(`${bound.tabId}::${bound.leafId}`)!
                )
              : composeMainTerminalSurfaces(graph, main, registered, exited, mountedSnapshot).leaves
        }
        return materializedLeaves
      }
    })
    composedGraphDeltas.set(result, {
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
      canonicalTabs: main.tabs,
      canonicalLeaves: main.leaves,
      boundComposedLeaves: this.boundComposedLeaves,
      getComposedLeaf: (leafKey) => this.composedByKey.get(leafKey)
    })
    return result
  }
}
