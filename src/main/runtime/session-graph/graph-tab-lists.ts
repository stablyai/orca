import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { IncomingWindowGraph } from './incoming-window-graph'
import type { WindowGraphDeps } from './window-graph-contract'
import { bumpGraphOnlyMobileChangedWorktrees } from './window-graph-stale-leaves'

/** Stores the tab lists the graph brings; returns the workspaces whose list changed. */
export function syncGraphTabLists(
  tabs: SessionTabLists,
  { windowId, graph, rendererGraph, rendererGeneration, scopedTitleAuthority }: IncomingWindowGraph,
  resyncWorktrees: Set<string>,
  absorbedAliases: Map<string, string[]>
): Set<string> {
  return tabs.syncMobileSessionTabs(
    graph.mobileSessionTabs,
    graph.unchangedMobileSessionWorktrees,
    resyncWorktrees,
    rendererGeneration,
    rendererGraph.mobileSessionTabs,
    scopedTitleAuthority?.record,
    absorbedAliases,
    windowId
  )
}

/** Adds the lists this window still owes main to those it is asked to send again. */
export function consumeGraphTabListResync(
  { window, tabs }: Pick<WindowGraphDeps, 'window' | 'tabs'>,
  { windowId, graph }: IncomingWindowGraph,
  resyncWorktrees: Set<string>
): void {
  window.graphAuthority.publishers.consumeWindowMobileResync(
    windowId,
    graph.mobileSessionTabs,
    tabs.mobileSessionTabsByWorktree,
    resyncWorktrees
  )
}

/** Gives a new version to each list that reads differently although the graph brought no list for it. */
export function bumpGraphOnlyTabLists(
  tabs: SessionTabLists,
  visiblyChanged: Iterable<string>,
  changedMobileWorktrees: Set<string>
): void {
  bumpGraphOnlyMobileChangedWorktrees(
    visiblyChanged,
    changedMobileWorktrees,
    tabs.mobileSessionTabsByWorktree,
    (worktreeId, stored) => tabs.bumpMobileSessionSnapshotVersion(worktreeId, stored)
  )
}
