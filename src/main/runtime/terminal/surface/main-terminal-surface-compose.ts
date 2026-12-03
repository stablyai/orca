// The window graph with main's panes in place of the window's for the workspaces main owns.

import type { RuntimeSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  pairedRuntimeHostOfBinding,
  terminalHoldsPane,
  type BoundTerminal,
  type MainTerminalSurfaces
} from './terminal-surface-index'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { verifyComposedLeafCache } from './terminal-surface-oracle'

type MountedLeaf = NonNullable<RuntimeSyncWindowGraph['mountedLeaves']>[number]
type ComposedLeaf = RuntimeSyncWindowGraph['leaves'][number]
type BoundLeaf = MainTerminalSurfaces['leaves'][number]

const composedLeaves = new WeakMap<
  BoundLeaf,
  { holds: boolean; shown: MountedLeaf | undefined; leaf: ComposedLeaf }
>()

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
  exited: (ptyId: string) => boolean
): RuntimeSyncWindowGraph {
  const mountedLeaves = graph.mountedLeaves
  let mounted: Map<string, MountedLeaf> | null = null
  if (mountedLeaves && mountedLeaves.length > 0) {
    mounted = new Map()
    for (const leaf of mountedLeaves) {
      mounted.set(`${leaf.tabId}::${leaf.leafId}`, leaf)
    }
  }
  const owned = main.worktreeIds
  let nonMainTabs: RuntimeSyncWindowGraph['tabs'] | null = null
  for (const tab of graph.tabs) {
    if (!owned.has(tab.worktreeId)) {
      ;(nonMainTabs ??= []).push(tab)
    }
  }
  let nonMainLeaves: RuntimeSyncWindowGraph['leaves'] | null = null
  for (const leaf of graph.leaves) {
    if (!owned.has(leaf.worktreeId)) {
      ;(nonMainLeaves ??= []).push(leaf)
    }
  }
  const tabs = nonMainTabs ? [...nonMainTabs, ...main.tabs] : main.tabs
  const composedMainLeaves: ComposedLeaf[] = []
  for (const bound of main.leaves) {
    let paneKey: string | undefined
    let holds = false
    if (bound.ptyId !== null && !exited(bound.ptyId)) {
      const terminal = registered(bound.ptyId)
      if (terminal !== null) {
        paneKey = `${bound.tabId}::${bound.leafId}`
        holds =
          terminalHoldsPane(terminal, bound, main.paneFacts.get(paneKey)) ||
          pairedRuntimeHostOfBinding(bound.ptyId) !== null
      } else {
        holds = pairedRuntimeHostOfBinding(bound.ptyId) !== null
      }
    }
    const shown =
      mounted !== null ? mounted.get(paneKey ?? `${bound.tabId}::${bound.leafId}`) : undefined
    // Main's republish sends the same panes and mount facts again: the same composed leaf keeps its identity.
    const kept = composedLeaves.get(bound)
    if (kept && kept.holds === holds && kept.shown === shown) {
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        main.leaves.length <= 256 &&
        isMainLayoutCacheOracleEnabled()
      ) {
        verifyComposedLeafCache(
          kept.leaf,
          composedLeaf(bound, holds, shown),
          paneKey ?? `${bound.tabId}::${bound.leafId}`
        )
      }
      composedMainLeaves.push(kept.leaf)
      continue
    }
    const leaf = composedLeaf(bound, holds, shown)
    composedLeaves.set(bound, { holds, shown, leaf })
    composedMainLeaves.push(leaf)
  }
  const leaves = nonMainLeaves ? [...nonMainLeaves, ...composedMainLeaves] : composedMainLeaves
  return {
    ...graph,
    tabs,
    leaves
  }
}
