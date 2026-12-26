import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import type { GraphInstallSettlement } from './graph-install-settlement'
import type { GraphLeafTerminals } from './graph-leaf-terminals'
import type { AppliedGraph, IncomingWindowGraph } from './incoming-window-graph'
import type { IncrementalWindowGraphHost } from './incremental-window-graph-host'
import { applyIncrementalWindowGraphInstall } from './incremental-window-graph-install'
import { reconcileRemovedWindowGraphLeaf } from './incremental-window-graph-leaves'
import {
  bumpGraphOnlyTabLists,
  consumeGraphTabListResync,
  syncGraphTabLists
} from './graph-tab-lists'
import type { IncrementalInstallStart, InstalledWindowGraph } from './installed-window-graph'
import type { WindowGraphDeps } from './window-graph-contract'

type TabListHost = Pick<
  IncrementalWindowGraphHost,
  | 'syncMobileSessionTabs'
  | 'consumeWindowGraphMobileResync'
  | 'captureRendererStatusBindings'
  | 'captureMainOwnership'
  | 'bumpGraphOnlyMobileChangedWorktrees'
  | 'finishInstalledGraph'
>
type LeafHost = Pick<
  IncrementalWindowGraphHost,
  | 'markPtyColdParked'
  | 'clearPtyColdParked'
  | 'isLeafRemountingLivePty'
  | 'graphLeafConnected'
  | 'recordNonMainLeafPtyWorktree'
  | 'retainOrInvalidateLeafHandle'
  | 'reconcileRemovedLeaf'
  | 'followExportedPaneKeys'
  | 'reconcilePtyIncarnationHandles'
>
type GraphHost = Omit<IncrementalWindowGraphHost, keyof TabListHost | keyof LeafHost>

/** Installs a graph main composed by applying only what changed: work follows the touched panes. */
export class IncrementalGraphInstall {
  constructor(
    private readonly deps: Pick<WindowGraphDeps, 'window' | 'records' | 'tabs'>,
    private readonly installed: InstalledWindowGraph,
    private readonly leafTerminals: GraphLeafTerminals,
    private readonly settlement: GraphInstallSettlement
  ) {}

  /** Null when the change cannot be told from the last graph, and the whole graph must be installed. */
  tryInstall(incoming: IncomingWindowGraph): AppliedGraph | null {
    const { graphDelta } = incoming
    if (graphDelta === null || !this.canPatch(incoming, graphDelta)) {
      return null
    }
    const start = this.installed.beginIncremental()
    const applied = applyIncrementalWindowGraphInstall({
      ...this.graphHost(incoming, graphDelta, start),
      ...this.tabListHost(incoming),
      ...this.leafHost(incoming)
    })
    if (!applied) {
      this.installed.abandonIncremental()
      return null
    }
    this.installed.endIncremental(graphDelta.toToken, start)
    return applied
  }

  private canPatch(incoming: IncomingWindowGraph, delta: ComposedGraphDelta): boolean {
    return (
      delta.incremental &&
      this.installed.isBaseOf(delta) &&
      this.deps.window.graphStatus === 'ready' &&
      incoming.windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.deps.records.detachedPreAllocatedLeaves.size === 0 &&
      incoming.mainOwnership.isStill(delta.mainWorktreeIds)
    )
  }

  private graphHost(
    { windowId, isAuthoritative, graph, rendererGraph, rendererGeneration }: IncomingWindowGraph,
    graphDelta: ComposedGraphDelta,
    start: IncrementalInstallStart
  ): GraphHost {
    const { records } = this.deps
    return {
      windowId,
      graph,
      rendererGraph,
      rendererGeneration,
      graphDelta,
      trackedMainOwned: graphDelta.mainWorktreeIds,
      isAuthoritativeGraphPublisher: isAuthoritative,
      dirtyPtyIds: start.dirtyPtyIds,
      settleAllBoundLeaves: start.settleAllBoundLeaves,
      provisionalRetainedLeafKeys: this.installed.provisionalRetainedLeafKeys,
      leafRecordReuse: this.installed.leafRecords,
      ptysById: records.ptysById,
      leavesByPtyId: records.leavesByPtyId,
      getTabs: () => records.windowTabs,
      getLeaves: () => records.leaves,
      getLeafKey: (tabId, leafId) => records.getLeafKey(tabId, leafId),
      graphSequence: () => records.graphSequence,
      nextTitleObservationSequence: () => records.nextTitleObservationSequence(),
      advanceGraphSequence: () => records.terminalIdentity.advanceGraphSequence(),
      patchTabs: (...patch) => records.terminalIdentity.patchTabs(...patch),
      patchLeaves: (...patch) => records.terminalIdentity.patchLeaves(...patch),
      setLeavesByPtyId: (next) => records.replaceLeafIndex(next)
    }
  }

  private tabListHost(incoming: IncomingWindowGraph): TabListHost {
    const { tabs } = this.deps
    return {
      syncMobileSessionTabs: (resyncWorktrees, absorbedAliases) =>
        syncGraphTabLists(tabs, incoming, resyncWorktrees, absorbedAliases),
      consumeWindowGraphMobileResync: (resyncWorktrees) =>
        consumeGraphTabListResync(this.deps, incoming, resyncWorktrees),
      captureRendererStatusBindings: (changedMobileWorktrees, boundStatusWorktrees) =>
        tabs.rendererStatusMembership.captureBindings(
          incoming.rendererGraph,
          changedMobileWorktrees,
          boundStatusWorktrees
        ),
      captureMainOwnership: () => tabs.captureMainOwnership(),
      bumpGraphOnlyMobileChangedWorktrees: (visibleChanged, changedMobile) =>
        bumpGraphOnlyTabLists(tabs, visibleChanged, changedMobile),
      finishInstalledGraph: ({ previousLeafSnapshots, ...outcome }) =>
        this.settlement.finish(incoming, {
          ...outcome,
          previousLeaves: previousLeafSnapshots,
          graphWasReady: true
        })
    }
  }

  private leafHost({ mainOwnership }: IncomingWindowGraph): LeafHost {
    const { records } = this.deps
    const { leafTerminals } = this
    return {
      markPtyColdParked: (ptyId) => leafTerminals.markColdParked(ptyId),
      clearPtyColdParked: (ptyId) => leafTerminals.clearColdParked(ptyId),
      isLeafRemountingLivePty: (ptyId, incomingPtyIds) =>
        leafTerminals.isRemountingLivePty(ptyId, incomingPtyIds),
      graphLeafConnected: (ptyId, _worktreeId, mainOwns) =>
        leafTerminals.isConnected(ptyId, mainOwns),
      recordNonMainLeafPtyWorktree: (leaf, existing, existingPty) => {
        if (leaf.ptyId) {
          leafTerminals.recordShown(leaf, leaf.ptyId, existing, existingPty, mainOwnership)
        }
      },
      retainOrInvalidateLeafHandle: (...replaced) =>
        leafTerminals.releaseReplacedHandle(...replaced),
      reconcileRemovedLeaf: (oldLeafKey, oldLeaf, nextPtyIds, upsertedRecords, removedLeafKeys) =>
        reconcileRemovedWindowGraphLeaf({
          ...leafTerminals.departedLeafHost(),
          oldLeafKey,
          oldLeaf,
          nextPtyIds,
          onProcesslessLeafDropped: this.installed.leafRecords.noteProcesslessChange,
          carrySleptLeafHandle: (leafKey) =>
            records.sleptLeafHandles.carryIncremental(leafKey, upsertedRecords, removedLeafKeys)
        }),
      followExportedPaneKeys: () => records.followExportedPaneKeys(),
      reconcilePtyIncarnationHandles: () => records.terminalHandles.reconcileIncarnations()
    }
  }
}
