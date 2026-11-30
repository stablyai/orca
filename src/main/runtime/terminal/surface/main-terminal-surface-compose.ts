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
import { verifyComposeIndexCache } from './graph-sync-cache-oracle'

type MountedLeaf = NonNullable<RuntimeSyncWindowGraph['mountedLeaves']>[number]
type ComposedLeaf = RuntimeSyncWindowGraph['leaves'][number]
type BoundLeaf = MainTerminalSurfaces['leaves'][number]

const composedLeaves = new WeakMap<
  BoundLeaf,
  { holds: boolean; shown: MountedLeaf | undefined; leaf: ComposedLeaf }
>()

/** Each pane's `tabId::leafId`, kept per leaf so a republish does not rebuild and rehash it. */
const paneKeys = new WeakMap<BoundLeaf, string>()

function paneKeyOf(bound: BoundLeaf): string {
  let key = paneKeys.get(bound)
  if (key === undefined) {
    key = `${bound.tabId}::${bound.leafId}`
    paneKeys.set(bound, key)
  } else if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyComposeIndexCache('paneKey', key, `${bound.tabId}::${bound.leafId}`)
  }
  return key
}

/** Main's republish resends the window's last mount facts, so their index is kept per list. */
const mountedIndexes = new WeakMap<readonly MountedLeaf[], ReadonlyMap<string, MountedLeaf>>()
const NO_MOUNTED_LEAVES: readonly MountedLeaf[] = []

function mountedByPane(
  leaves: readonly MountedLeaf[] = NO_MOUNTED_LEAVES
): ReadonlyMap<string, MountedLeaf> {
  const build = () => new Map(leaves.map((leaf) => [`${leaf.tabId}::${leaf.leafId}`, leaf]))
  let index = mountedIndexes.get(leaves)
  if (!index) {
    index = build()
    mountedIndexes.set(leaves, index)
  } else if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyComposeIndexCache('mountedLeaves', [...index], [...build()])
  }
  return index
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
  const mounted = mountedByPane(graph.mountedLeaves)
  const notMain = (surface: { worktreeId: string }): boolean =>
    !main.worktreeIds.has(surface.worktreeId)
  return {
    ...graph,
    tabs: [...graph.tabs.filter(notMain), ...main.tabs],
    leaves: [
      ...graph.leaves.filter(notMain),
      ...main.leaves.map((bound) => {
        const holds =
          bound.ptyId !== null &&
          !exited(bound.ptyId) &&
          (pairedRuntimeHostOfBinding(bound.ptyId) !== null ||
            terminalHoldsPane(registered(bound.ptyId), bound, main.paneFacts.get(paneKeyOf(bound))))
        const shown = mounted.get(paneKeyOf(bound))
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
              `${bound.tabId}::${bound.leafId}`
            )
          }
          return kept.leaf
        }
        const leaf = composedLeaf(bound, holds, shown)
        composedLeaves.set(bound, { holds, shown, leaf })
        return leaf
      })
    ]
  }
}
