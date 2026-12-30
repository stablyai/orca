// The window graph with main's panes in place of the window's for the workspaces main owns.

import type {
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  terminalHoldsPane,
  type BoundTerminal,
  type MainTerminalSurfaces
} from './terminal-surface-index'
import { pairedRuntimeHostOfBinding } from './terminal-surface-routing'
import { isMainLayoutCacheOracleEnabled } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import { verifyComposedLeafCache } from './terminal-surface-oracle'
import type { MainSurfacesDelta } from './terminal-surface-splice'

type MountedLeaf = NonNullable<RuntimeSyncWindowGraph['mountedLeaves']>[number]
type ComposedLeaf = RuntimeSyncWindowGraph['leaves'][number]
type BoundLeaf = MainTerminalSurfaces['leaves'][number]

const composedLeaves = new WeakMap<
  BoundLeaf,
  { holds: boolean; shown: MountedLeaf | undefined; leaf: ComposedLeaf }
>()

const nonMainTabsCache = new WeakMap<
  readonly RuntimeSyncWindowGraph['tabs'][number][],
  { worktreeIds: ReadonlySet<string>; filtered: RuntimeSyncWindowGraph['tabs'] }
>()

const nonMainLeavesCache = new WeakMap<
  readonly RuntimeSyncWindowGraph['leaves'][number][],
  { worktreeIds: ReadonlySet<string>; filtered: RuntimeSyncWindowGraph['leaves'] }
>()

export function filterNonMainTabs(
  tabs: RuntimeSyncWindowGraph['tabs'],
  worktreeIds: ReadonlySet<string>
): RuntimeSyncWindowGraph['tabs'] {
  if (tabs.length === 0) {
    return tabs
  }
  const cached = nonMainTabsCache.get(tabs)
  if (cached && cached.worktreeIds === worktreeIds) {
    return cached.filtered
  }
  const filtered = tabs.filter((surface) => !worktreeIds.has(surface.worktreeId))
  nonMainTabsCache.set(tabs, { worktreeIds, filtered })
  return filtered
}

export function filterNonMainLeaves(
  leaves: RuntimeSyncWindowGraph['leaves'],
  worktreeIds: ReadonlySet<string>
): RuntimeSyncWindowGraph['leaves'] {
  if (leaves.length === 0) {
    return leaves
  }
  const cached = nonMainLeavesCache.get(leaves)
  if (cached && cached.worktreeIds === worktreeIds) {
    return cached.filtered
  }
  const filtered = leaves.filter((surface) => !worktreeIds.has(surface.worktreeId))
  nonMainLeavesCache.set(leaves, { worktreeIds, filtered })
  return filtered
}

function composedLeaf(
  bound: BoundLeaf,
  holds: boolean,
  shown: MountedLeaf | undefined
): ComposedLeaf {
  const leaf = bound.ptyId && !holds ? { ...bound, ptyId: null } : bound
  if (!shown) {
    return { ...leaf, parked: true }
  }
  return {
    ...leaf,
    paneRuntimeId: shown.paneRuntimeId,
    paneTitle: shown.paneTitle ?? null,
    paneTitleAuthoritativeRevision: shown.paneTitleAuthoritativeRevision,
    ...(shown.parked ? { parked: true } : {})
  }
}

export function composeSingleMainLeaf(
  bound: BoundLeaf,
  paneFacts: MainTerminalSurfaces['paneFacts'],
  registered: (ptyId: string) => BoundTerminal | null,
  exited: (ptyId: string) => boolean,
  shown: MountedLeaf | undefined,
  verifyOracle: boolean
): ComposedLeaf {
  let holds = false
  if (bound.ptyId !== null && !exited(bound.ptyId)) {
    if (pairedRuntimeHostOfBinding(bound.ptyId) !== null) {
      holds = true
    } else {
      const terminal = registered(bound.ptyId)
      if (terminal !== null) {
        holds = terminalHoldsPane(terminal, bound, paneFacts.get(`${bound.tabId}::${bound.leafId}`))
      }
    }
  }
  // Main's republish sends the same panes and mount facts again: the same composed leaf keeps its identity.
  const kept = composedLeaves.get(bound)
  if (kept && kept.holds === holds && kept.shown === shown) {
    if (verifyOracle && (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test')) {
      verifyComposedLeafCache(
        kept.leaf,
        composedLeaf(bound, holds, shown),
        `${bound.tabId}::${bound.leafId}`
      )
    }
    return kept.leaf
  }
  const leaf = composedLeaf(bound, holds, shown)
  composedLeaves.set(bound, { holds, shown, leaf })
  return leaf
}

/** Replace window panes for main-owned workspaces; reuse mounted renderer ids/titles, park others, and expose bound terminals only after registration. */
export function composeMainTerminalSurfaces(
  graph: RuntimeSyncWindowGraph,
  main: MainTerminalSurfaces,
  /** The registered terminal of that id: a saved binding alone is not a live one. */
  registered: (ptyId: string) => BoundTerminal | null,
  /** Certified exit: the pane keeps its binding in the layout but shows no terminal, as the window draws it. */
  exited: (ptyId: string) => boolean,
  /** Pre-merged mounted leaves across all live windows; avoids rebuilding a map per sync. */
  mountedByKey?: ReadonlyMap<string, MountedLeaf>
): RuntimeSyncWindowGraph {
  const mountedLeaves = graph.mountedLeaves
  let mounted: ReadonlyMap<string, MountedLeaf> | null = mountedByKey ?? null
  if (mounted === null && mountedLeaves && mountedLeaves.length > 0) {
    const built = new Map<string, MountedLeaf>()
    for (const leaf of mountedLeaves) {
      built.set(`${leaf.tabId}::${leaf.leafId}`, leaf)
    }
    mounted = built
  }
  let mountedTabIds: Set<string> | null = null
  if (mounted !== null && mounted.size > 0) {
    mountedTabIds = new Set<string>()
    for (const leaf of mounted.values()) {
      mountedTabIds.add(leaf.tabId)
    }
  }
  const nonMainTabs = filterNonMainTabs(graph.tabs, main.worktreeIds)
  const nonMainLeaves = filterNonMainLeaves(graph.leaves, main.worktreeIds)
  const verifyOracle =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    main.leaves.length <= 256 &&
    isMainLayoutCacheOracleEnabled()
  const mainComposedLeaves = main.leaves.map((bound) => {
    const shown =
      mountedTabIds !== null && mountedTabIds.has(bound.tabId)
        ? mounted!.get(`${bound.tabId}::${bound.leafId}`)
        : undefined
    return composeSingleMainLeaf(bound, main.paneFacts, registered, exited, shown, verifyOracle)
  })
  return {
    ...graph,
    tabs: nonMainTabs.length === 0 ? [...main.tabs] : [...nonMainTabs, ...main.tabs],
    leaves:
      nonMainLeaves.length === 0 ? mainComposedLeaves : [...nonMainLeaves, ...mainComposedLeaves]
  }
}

const EMPTY_MOUNTED_MAP: ReadonlyMap<string, MountedLeaf> = new Map()

export function filterOwnedMobileSessionTabs(
  graph: RuntimeSyncWindowGraph,
  owned: ReadonlySet<string>,
  override?: Pick<RuntimeSyncWindowGraph, 'tabs' | 'leaves'>
): RuntimeSyncWindowGraph {
  const filteredMobileSessionTabs = graph.mobileSessionTabs?.some((rows) =>
    owned.has(rows.worktree)
  )
    ? graph.mobileSessionTabs.filter((rows) => !owned.has(rows.worktree))
    : undefined
  if (!override) {
    return filteredMobileSessionTabs !== undefined
      ? { ...graph, mobileSessionTabs: filteredMobileSessionTabs }
      : graph
  }
  return {
    ...graph,
    ...override,
    ...(filteredMobileSessionTabs !== undefined
      ? { mobileSessionTabs: filteredMobileSessionTabs }
      : {})
  }
}

export function resolveMountedLeavesMap(
  graph: RuntimeSyncWindowGraph,
  mountedByKey?: ReadonlyMap<string, MountedLeaf>
): ReadonlyMap<string, MountedLeaf> {
  if (mountedByKey) {
    return mountedByKey
  }
  const mountedLeaves = graph.mountedLeaves
  if (!mountedLeaves || mountedLeaves.length === 0) {
    return EMPTY_MOUNTED_MAP
  }
  const built = new Map<string, MountedLeaf>()
  for (const leaf of mountedLeaves) {
    built.set(`${leaf.tabId}::${leaf.leafId}`, leaf)
  }
  return built
}

export function collectSurfaceDeltaKeys(surfaceDelta: MainSurfacesDelta): {
  removedTabIds: string[]
  upsertTabs: readonly RuntimeSyncedTab[]
  removedLeafKeys: string[]
  tabsOrderChanged: boolean
  leavesOrderChanged: boolean
} | null {
  const addedLeafKeys = new Set<string>()
  for (const leaf of surfaceDelta.addedLeaves) {
    const key = `${leaf.tabId}::${leaf.leafId}`
    if (addedLeafKeys.has(key)) {
      return null
    }
    addedLeafKeys.add(key)
  }
  const removedSeen = new Set<string>()
  const removedLeafKeys: string[] = []
  for (const leaf of surfaceDelta.removedLeaves) {
    const key = `${leaf.tabId}::${leaf.leafId}`
    if (removedSeen.has(key)) {
      return null
    }
    removedSeen.add(key)
    if (!addedLeafKeys.has(key)) {
      removedLeafKeys.push(key)
    }
  }
  const addedTabIds = new Set(surfaceDelta.addedTabs.map((tab) => tab.tabId))
  const removedTabIds = surfaceDelta.removedTabs
    .filter((tab) => !addedTabIds.has(tab.tabId))
    .map((tab) => tab.tabId)
  const sameTabOrder =
    surfaceDelta.removedTabs.length === surfaceDelta.addedTabs.length &&
    surfaceDelta.removedTabs.every(
      (tab, index) => tab.tabId === surfaceDelta.addedTabs[index]!.tabId
    )
  const sameLeafOrder =
    surfaceDelta.removedLeaves.length === surfaceDelta.addedLeaves.length &&
    surfaceDelta.removedLeaves.every(
      (leaf, index) =>
        leaf.tabId === surfaceDelta.addedLeaves[index]!.tabId &&
        leaf.leafId === surfaceDelta.addedLeaves[index]!.leafId
    )
  return {
    removedTabIds,
    upsertTabs: surfaceDelta.addedTabs,
    removedLeafKeys,
    tabsOrderChanged: surfaceDelta.addedTabs.length > 0 && !sameTabOrder,
    leavesOrderChanged: surfaceDelta.addedLeaves.length > 0 && !sameLeafOrder
  }
}
