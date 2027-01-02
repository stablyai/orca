import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeSyncedLeaf
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { recordLayoutFallback } from '#shared/workspace-layout/layout-fallback-counters'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { keepDetachedPreAllocatedLeaves } from './detached-pre-allocated-leaves'
import type { GraphInstallSettlement } from './graph-install-settlement'
import type { GraphLeafTerminals } from './graph-leaf-terminals'
import { GraphLeafWalk, type LeafWalkInput, type StatusBindings } from './graph-leaf-walk'
import {
  bumpGraphOnlyTabLists,
  consumeGraphTabListResync,
  syncGraphTabLists
} from './graph-tab-lists'
import type { AppliedGraph, IncomingWindowGraph } from './incoming-window-graph'
import type { InstalledWindowGraph } from './installed-window-graph'
import { haveOrchestrationRelevantLeavesChanged } from './sync-leaf-record'
import { visibleGraphChangedWorktrees } from './visible-graph-changed-worktrees'
import type { WindowGraphDeps } from './window-graph-contract'
import { reconcileStaleWindowGraphLeaves } from './window-graph-stale-leaves'

/** Installs a graph by walking every tab and pane it names, and every pane it no longer names. */
export class FullGraphInstall {
  constructor(
    private readonly deps: Pick<
      WindowGraphDeps,
      'window' | 'records' | 'sessions' | 'tabs' | 'registry'
    >,
    private readonly installed: InstalledWindowGraph,
    private readonly leafTerminals: GraphLeafTerminals,
    private readonly settlement: GraphInstallSettlement
  ) {}

  install(incoming: IncomingWindowGraph): AppliedGraph {
    const { window, records, sessions } = this.deps
    this.installed.beginFull()
    const { windowTabs: previousTabs, leaves: previousLeaves } = records
    const graphWasReady = window.graphStatus === 'ready'
    records.terminalIdentity.replaceTabs(incoming.graph.tabs)
    const syncedLeaves = sessions.sessionSurfaceMembership.fenceLeaves(incoming.graph.leaves)
    const tabLists = this.syncTabLists(incoming)
    const { changedMobileWorktrees, mobileSessionResyncWorktrees } = tabLists

    const statusBindings = this.captureStatusBindings(incoming, changedMobileWorktrees)
    const walk = this.walkLeaves({
      incoming,
      leaves: syncedLeaves,
      changedMobileWorktrees,
      statusBindings,
      syncedAt: this.stampGraph(incoming)
    })
    const leavesChanged = this.replaceLeaves(walk.leaves, previousLeaves)
    records.followExportedPaneKeys()
    records.terminalHandles.reconcileIncarnations()
    if (records.windowTabs !== previousTabs || leavesChanged) {
      bumpGraphOnlyTabLists(
        this.deps.tabs,
        visibleGraphChangedWorktrees(
          previousTabs,
          previousLeaves,
          records.windowTabs,
          records.leaves
        ),
        changedMobileWorktrees
      )
    }
    this.settlement.finish(incoming, {
      ...tabLists,
      ...statusBindings,
      previousLeaves,
      graphWasReady,
      invalidateOrchestrationReply:
        !graphWasReady ||
        (leavesChanged && haveOrchestrationRelevantLeavesChanged(previousLeaves, records.leaves))
    })
    this.installed.endFull(this.patchableToken(incoming, syncedLeaves, walk.leaves))
    return { mobileSessionResyncWorktrees, activityDelta: null }
  }

  private syncTabLists(incoming: IncomingWindowGraph) {
    const mobileSessionResyncWorktrees = new Set<string>()
    const absorbedMobileAliases = new Map<string, string[]>()
    const changedMobileWorktrees = syncGraphTabLists(
      this.deps.tabs,
      incoming,
      mobileSessionResyncWorktrees,
      absorbedMobileAliases
    )
    consumeGraphTabListResync(this.deps, incoming, mobileSessionResyncWorktrees)
    return { mobileSessionResyncWorktrees, absorbedMobileAliases, changedMobileWorktrees }
  }

  /** A graph main did not compose is bound pane by pane as the walk meets it. */
  private captureStatusBindings(
    { graph, rendererGraph }: IncomingWindowGraph,
    changedMobileWorktrees: ReadonlySet<string>
  ): StatusBindings {
    const boundStatusWorktrees = new Set<string>()
    const rendererBindings =
      graph === rendererGraph
        ? new Map<string, string | null>()
        : this.deps.tabs.rendererStatusMembership.captureBindings(
            rendererGraph,
            changedMobileWorktrees,
            boundStatusWorktrees
          )
    return { rendererBindings, boundStatusWorktrees }
  }

  private stampGraph({ windowId }: IncomingWindowGraph): number {
    const { records } = this.deps
    const syncedAt = records.nextTitleObservationSequence()
    // A terminal recorded after this stamp outlives the graph; an older one goes with it (pty-recorded-surface-topology.ts).
    // Exempt the one-shot headless placeholder: it names no renderer panes and cannot re-stamp later claims (#18191).
    if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      records.terminalIdentity.advanceGraphSequence()
    }
    return syncedAt
  }

  private walkLeaves(input: LeafWalkInput): GraphLeafWalk {
    const { records } = this.deps
    const walk = new GraphLeafWalk(this.deps, this.installed, this.leafTerminals, input)
    walk.run()
    if (walk.keptLeafCount < records.leaves.size) {
      recordLayoutFallback('window_graph.stale_leaves_full_scan')
      this.reconcileDepartedLeaves(walk)
    }
    keepDetachedPreAllocatedLeaves(
      records.detachedPreAllocatedLeaves,
      { leaves: walk.leaves, ptyIds: walk.ptyIds },
      (ptyId) => records.handleByPtyId.has(ptyId),
      (leaf) => records.getLeafKey(leaf.tabId, leaf.leafId)
    )
    return walk
  }

  private reconcileDepartedLeaves(walk: GraphLeafWalk): void {
    const { records } = this.deps
    reconcileStaleWindowGraphLeaves({
      ...this.leafTerminals.departedLeafHost(),
      previousLeaves: records.leaves,
      nextLeaves: walk.leaves,
      nextPtyIds: walk.ptyIds,
      preserveLivePtysDuringReload: walk.isReload,
      getPtyIncarnationId: (ptyId) => records.ptysById.get(ptyId)?.incarnationId,
      onProcesslessLeafDropped: this.installed.leafRecords.noteProcesslessChange,
      carrySleptLeafHandle: (leafKey, leaves) => records.sleptLeafHandles.carry(leafKey, leaves),
      onReloadPreservedLeaf: (leafKey) => this.installed.provisionalRetainedLeafKeys.add(leafKey)
    })
  }

  /** Returns whether any pane's record changed. */
  private replaceLeaves(
    leaves: Map<string, RuntimeLeafRecord>,
    previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  ): boolean {
    const { records } = this.deps
    const { leafRecords } = this.installed
    records.terminalIdentity.replaceLeaves(leaves, leafRecords.takeProcesslessChanges())
    const changed = records.leaves !== previousLeaves
    leafRecords.settle(leaves, records.leaves)
    if (changed) {
      records.rebuildLeafPtyIndex()
    }
    return changed
  }

  /** Names this graph for the next one to patch, or null when the records hold more or less than it says. */
  private patchableToken(
    { windowId, graph, graphDelta }: IncomingWindowGraph,
    syncedLeaves: readonly RuntimeSyncedLeaf[],
    leaves: ReadonlyMap<string, RuntimeLeafRecord>
  ): symbol | null {
    const holdsExactlyTheGraph =
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.deps.window.graphStatus === 'ready' &&
      this.deps.records.detachedPreAllocatedLeaves.size === 0 &&
      syncedLeaves.length === graph.leaves.length &&
      leaves.size === syncedLeaves.length
    return holdsExactlyTheGraph ? (graphDelta?.toToken ?? null) : null
  }
}
