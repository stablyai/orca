// Maintains composed main-owned leaves incrementally across layout edits and mount/PTY changes.

import type {
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BoundTerminal, MainTerminalSurfaces } from './terminal-surface-index'
import { surfaceLeafCount } from './terminal-surface-assembled'
import { isMainLayoutCacheOracleEnabled } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import { verifyIncrementalComposedGraph } from './graph-sync-cache-oracle'
import { surfaceDeltaBetween, type MainSurfacesDelta } from './terminal-surface-splice'
import {
  addReverseSetEntry,
  buildIncrementalComposedGraph,
  collectMountedChanges,
  removeReverseSetEntry,
  setOptionalMapEntry,
  type ComposedGraphDelta
} from './incremental-main-surface-delta'
import {
  collectSurfaceDeltaKeys,
  composeMainTerminalSurfaces,
  composeSingleMainLeaf,
  filterNonMainLeaves,
  filterNonMainTabs,
  resolveMountedLeavesMap
} from './main-terminal-surface-compose'

export type { ComposedGraphDelta }

type MountedLeaf = NonNullable<RuntimeSyncWindowGraph['mountedLeaves']>[number]
type ComposedLeaf = RuntimeSyncWindowGraph['leaves'][number]
type BoundLeaf = MainTerminalSurfaces['leaves'][number]

const composedGraphDeltas = new WeakMap<RuntimeSyncWindowGraph, ComposedGraphDelta>()

export function composedGraphDeltaOf(graph: RuntimeSyncWindowGraph): ComposedGraphDelta | null {
  return composedGraphDeltas.get(graph) ?? null
}

type IncrementalComposeDirtyHints = {
  /** PTY ids whose registration, liveness, incarnation, or workspace changed; `null` rechecks all bound leaves. */
  dirtyPtyIds?: ReadonlySet<string> | null
  /** Leaf keys whose merged mounted entry changed; `null` diffs against the last mounted snapshot. */
  changedMountedKeys?: ReadonlySet<string> | null
}

export class IncrementalMainSurfaceComposer {
  private lastMain: MainTerminalSurfaces | null = null
  private lastToken: symbol | null = null
  private composeEpoch = 0
  private readonly boundByKey = new Map<string, BoundLeaf>()
  private readonly boundWithPtyByKey = new Map<string, BoundLeaf>()
  private readonly boundKeysByPtyId = new Map<string, Set<string>>()
  private readonly composedByKey = new Map<string, ComposedLeaf>()
  private readonly boundComposedLeaves = new Map<string, ComposedLeaf>()
  private lastMountedSnapshot = new Map<string, MountedLeaf>()
  private lastMountedFrozen: ReadonlyMap<string, MountedLeaf> = new Map()

  reset(): void {
    this.lastMain = null
    this.lastToken = null
    this.composeEpoch += 1
    this.boundByKey.clear()
    this.boundWithPtyByKey.clear()
    this.boundKeysByPtyId.clear()
    this.composedByKey.clear()
    this.boundComposedLeaves.clear()
    this.lastMountedSnapshot.clear()
    this.lastMountedFrozen = new Map()
  }

  compose(
    graph: RuntimeSyncWindowGraph,
    main: MainTerminalSurfaces,
    registered: (ptyId: string) => BoundTerminal | null,
    exited: (ptyId: string) => boolean,
    mountedByKey?: ReadonlyMap<string, MountedLeaf>,
    dirty?: IncrementalComposeDirtyHints
  ): RuntimeSyncWindowGraph {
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
        mounted,
        dirty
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
        addReverseSetEntry(this.boundKeysByPtyId, bound.ptyId, key)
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
    this.lastMountedFrozen = new Map(mounted)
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
      getCanonicalTabs: () => main.tabs,
      getCanonicalLeaves: () => main.leaves,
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
    mounted: ReadonlyMap<string, MountedLeaf>,
    dirty?: IncrementalComposeDirtyHints
  ): RuntimeSyncWindowGraph | null {
    let removedTabIds: string[] = []
    let upsertTabs: readonly RuntimeSyncedTab[] = []
    let removedLeafKeys: string[] = []
    let tabsOrderChanged = false
    let leavesOrderChanged = false
    const dirtyPtyIds = dirty?.dirtyPtyIds ?? null
    const candidateLeafKeys =
      dirtyPtyIds === null ? new Set<string>(this.boundWithPtyByKey.keys()) : new Set<string>()

    if (surfaceDelta) {
      const parsed = collectSurfaceDeltaKeys(surfaceDelta)
      if (!parsed) {
        return null
      }
      ;({ removedTabIds, upsertTabs, removedLeafKeys, tabsOrderChanged, leavesOrderChanged } =
        parsed)
      this.updateBoundLeaves(removedLeafKeys, surfaceDelta.addedLeaves, candidateLeafKeys)
    }
    if (dirtyPtyIds !== null) {
      for (const ptyId of dirtyPtyIds) {
        const keys = this.boundKeysByPtyId.get(ptyId)
        if (!keys) {
          continue
        }
        for (const key of keys) {
          candidateLeafKeys.add(key)
        }
      }
    }
    const mountedSnapshot = this.updateMountedSnapshot(
      mounted,
      dirty?.changedMountedKeys ?? null,
      candidateLeafKeys
    )

    const verifyOracle =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      surfaceLeafCount(main) <= 256 &&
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
        setOptionalMapEntry(this.boundComposedLeaves, key, next.ptyId !== null ? next : null)
        upsertLeaves.push(next)
      }
    }
    if ((import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') && verifyOracle) {
      const fresh = composeMainTerminalSurfaces(graph, main, registered, exited, mounted)
      verifyIncrementalComposedGraph({
        canonicalLeaves: main.leaves,
        composedByKey: this.composedByKey,
        boundComposedLeaves: this.boundComposedLeaves,
        freshLeaves: fresh.leaves
      })
    }

    const fromToken = this.lastToken!
    const toToken = Symbol('composed-graph')
    const myEpoch = ++this.composeEpoch
    this.lastMain = main
    this.lastToken = toToken

    const { result, delta } = buildIncrementalComposedGraph({
      graph,
      main,
      surfaceDelta,
      fromToken,
      toToken,
      isCurrentEpoch: () => this.composeEpoch === myEpoch,
      composedByKey: this.composedByKey,
      boundComposedLeaves: this.boundComposedLeaves,
      registered,
      exited,
      mountedSnapshot,
      removedTabIds,
      upsertTabs,
      removedLeafKeys,
      upsertLeaves,
      tabsOrderChanged,
      leavesOrderChanged
    })
    composedGraphDeltas.set(result, delta)
    return result
  }

  /** Takes over removed and added panes; an added pane must be composed again, a removed one not. */
  private updateBoundLeaves(
    removedLeafKeys: readonly string[],
    addedLeaves: readonly BoundLeaf[],
    candidateLeafKeys: Set<string>
  ): void {
    for (const key of removedLeafKeys) {
      const previous = this.boundByKey.get(key)
      if (previous?.ptyId !== null && previous?.ptyId !== undefined) {
        removeReverseSetEntry(this.boundKeysByPtyId, previous.ptyId, key)
      }
      this.boundByKey.delete(key)
      this.boundWithPtyByKey.delete(key)
      this.composedByKey.delete(key)
      this.boundComposedLeaves.delete(key)
      candidateLeafKeys.delete(key)
    }
    for (const leaf of addedLeaves) {
      const key = `${leaf.tabId}::${leaf.leafId}`
      const previous = this.boundByKey.get(key)
      if (previous?.ptyId && previous.ptyId !== leaf.ptyId) {
        removeReverseSetEntry(this.boundKeysByPtyId, previous.ptyId, key)
      }
      if (leaf.ptyId !== null && leaf.ptyId !== previous?.ptyId) {
        addReverseSetEntry(this.boundKeysByPtyId, leaf.ptyId, key)
      }
      this.boundByKey.set(key, leaf)
      setOptionalMapEntry(this.boundWithPtyByKey, key, leaf.ptyId !== null ? leaf : null)
      candidateLeafKeys.add(key)
    }
  }

  /** Remembers what windows show now and adds the changed panes; without hints it compares them all. */
  private updateMountedSnapshot(
    mounted: ReadonlyMap<string, MountedLeaf>,
    changedMountedKeys: ReadonlySet<string> | null,
    candidateLeafKeys: Set<string>
  ): ReadonlyMap<string, MountedLeaf> {
    if (changedMountedKeys === null) {
      collectMountedChanges(mounted, this.lastMountedSnapshot, candidateLeafKeys)
      const mountedSnapshot = new Map(mounted)
      this.lastMountedSnapshot = new Map(mounted)
      this.lastMountedFrozen = mountedSnapshot
      return mountedSnapshot
    }
    for (const key of changedMountedKeys) {
      candidateLeafKeys.add(key)
      setOptionalMapEntry(this.lastMountedSnapshot, key, mounted.get(key) ?? null)
    }
    if (changedMountedKeys.size > 0) {
      this.lastMountedFrozen = new Map(mounted)
    }
    return this.lastMountedFrozen
  }
}
