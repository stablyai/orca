// The window graph with main's panes in place of the window's for the workspaces main owns.

import type { RuntimeSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  terminalHoldsPane,
  type BoundTerminal,
  type MainTerminalSurfaces
} from './terminal-surface-index'
import { pairedRuntimeHostOfBinding } from './terminal-surface-routing'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { verifyComposedLeafCache } from './terminal-surface-oracle'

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

function filterNonMainTabs(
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
  recordLayoutFallback('window_graph.non_main_filter_rebuild')
  const filtered = tabs.filter((surface) => !worktreeIds.has(surface.worktreeId))
  nonMainTabsCache.set(tabs, { worktreeIds, filtered })
  return filtered
}

function filterNonMainLeaves(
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
  recordLayoutFallback('window_graph.non_main_filter_rebuild')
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
    recordLayoutFallback('window_graph.mounted_map_rebuild')
    const built = new Map<string, MountedLeaf>()
    for (const leaf of mountedLeaves) {
      built.set(`${leaf.tabId}::${leaf.leafId}`, leaf)
    }
    mounted = built
  }
  const nonMainTabs = filterNonMainTabs(graph.tabs, main.worktreeIds)
  const nonMainLeaves = filterNonMainLeaves(graph.leaves, main.worktreeIds)
  const verifyOracle =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    main.leaves.length <= 256 &&
    isMainLayoutCacheOracleEnabled()
  const mainComposedLeaves = main.leaves.map((bound) => {
    let holds = false
    if (bound.ptyId !== null && !exited(bound.ptyId)) {
      if (pairedRuntimeHostOfBinding(bound.ptyId) !== null) {
        holds = true
      } else {
        const terminal = registered(bound.ptyId)
        if (terminal !== null) {
          holds = terminalHoldsPane(
            terminal,
            bound,
            main.paneFacts.get(`${bound.tabId}::${bound.leafId}`)
          )
        }
      }
    }
    const shown = mounted !== null ? mounted.get(`${bound.tabId}::${bound.leafId}`) : undefined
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
  })
  return {
    ...graph,
    tabs: nonMainTabs.length === 0 ? [...main.tabs] : [...nonMainTabs, ...main.tabs],
    leaves:
      nonMainLeaves.length === 0 ? mainComposedLeaves : [...nonMainLeaves, ...mainComposedLeaves]
  }
}
