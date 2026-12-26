import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { DesktopSessionFocusRuntime } from './desktop-session-focus-runtime'
import type { IncomingWindowGraph } from './incoming-window-graph'
import type { WindowGraphDeps } from './window-graph-contract'
import type { WindowGraphLifecycle } from './window-graph-lifecycle'
import { settleInstalledWindowGraphLeaves } from './window-graph-stale-leaves'

/** What an install found out, which the rest of the runtime must hear. */
export type GraphInstallOutcome = {
  /** Lists the window must send again. */
  mobileSessionResyncWorktrees: Set<string>
  absorbedMobileAliases: Map<string, string[]>
  changedMobileWorktrees: Set<string>
  boundStatusWorktrees: Set<string>
  rendererBindings: Map<string, string | null>
  previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  /** Only these panes changed; every bound pane when missing. */
  settledLeaves?: Iterable<RuntimeLeafRecord>
  graphWasReady: boolean
  invalidateOrchestrationReply: boolean
}

/** The steps after the records hold a new graph: mark it ready, then tell tab lists, titles, panes and mail. */
export class GraphInstallSettlement {
  constructor(
    private readonly deps: Pick<
      WindowGraphDeps,
      'window' | 'orchestration' | 'records' | 'agents' | 'mail' | 'tabs'
    >,
    private readonly lifecycle: WindowGraphLifecycle,
    private readonly desktopSessionFocus: DesktopSessionFocusRuntime
  ) {}

  finish(incoming: IncomingWindowGraph, outcome: GraphInstallOutcome): void {
    const focusWasReadable = this.desktopSessionFocus.isReadable()
    this.lifecycle.markGraphReady(incoming.windowId)
    this.publishInventory(incoming, outcome)
    const statusEpoch = this.deps.window.graphAuthority.recordGeneration(
      incoming.windowId,
      incoming.isAuthoritative,
      incoming.rendererGeneration
    )
    this.desktopSessionFocus.commitRendererFocus(
      incoming.windowId,
      incoming.rendererGeneration,
      incoming.rendererGraph,
      focusWasReadable
    )
    this.reconcileRendererStatus(incoming, outcome, statusEpoch)
    this.republishTitles(incoming, outcome)
    this.publishTabLists(outcome)
    this.settleLeaves(outcome)
    // A callback can take itself out of the list while it runs.
    Array.from(this.deps.window.graphSyncCallbacks).forEach((callback) => callback())
    if (outcome.invalidateOrchestrationReply) {
      this.deps.agents.agentProjections.orchestrationReply.invalidate()
    }
  }

  /** The list of lists is whole only once the window in charge has sent every one of them. */
  private publishInventory(
    { windowId, isAuthoritative, graph }: IncomingWindowGraph,
    { mobileSessionResyncWorktrees }: GraphInstallOutcome
  ): void {
    const namesTabLists =
      windowId === HEADLESS_RUNTIME_WINDOW_ID || graph.mobileSessionTabs !== undefined
    if (!isAuthoritative || !namesTabLists) {
      return
    }
    if (mobileSessionResyncWorktrees.size === 0) {
      this.deps.tabs.sessionTabsInventoryPublication.markPublished()
    } else {
      this.deps.tabs.sessionTabsInventoryPublication.withdraw()
    }
  }

  private reconcileRendererStatus(
    { windowId, isAuthoritative, rendererGraph }: IncomingWindowGraph,
    outcome: GraphInstallOutcome,
    statusEpoch: string | null
  ): void {
    if (typeof statusEpoch !== 'string') {
      return
    }
    this.deps.tabs.rendererStatusMembership.reconcile(
      windowId,
      statusEpoch,
      isAuthoritative,
      rendererGraph,
      outcome.rendererBindings,
      outcome.changedMobileWorktrees,
      outcome.boundStatusWorktrees
    )
  }

  private republishTitles(
    { scopedTitleAuthority, previousTitleAuthority }: IncomingWindowGraph,
    { changedMobileWorktrees }: GraphInstallOutcome
  ): void {
    if (scopedTitleAuthority) {
      scopedTitleAuthority.republish(changedMobileWorktrees)
    } else if (previousTitleAuthority) {
      this.deps.tabs.sessionTitles.republishChanges(previousTitleAuthority, changedMobileWorktrees)
    }
  }

  private publishTabLists({
    absorbedMobileAliases,
    changedMobileWorktrees
  }: GraphInstallOutcome): void {
    const { sessionTabsPublication, mobileSessionTabsByWorktree } = this.deps.tabs
    if (absorbedMobileAliases.size > 0) {
      sessionTabsPublication.publishAbsorbedAliases(absorbedMobileAliases, changedMobileWorktrees)
    }
    for (const worktreeId of changedMobileWorktrees) {
      if (mobileSessionTabsByWorktree.has(worktreeId)) {
        sessionTabsPublication.schedule(worktreeId)
      }
    }
  }

  private settleLeaves({
    previousLeaves,
    settledLeaves,
    graphWasReady
  }: GraphInstallOutcome): void {
    const { records, mail, orchestration } = this.deps
    settleInstalledWindowGraphLeaves({
      leavesByPtyId: records.leavesByPtyId,
      settledLeaves,
      getLeafKey: (tabId, leafId) => records.getLeafKey(tabId, leafId),
      previousLeaves,
      graphWasReady,
      hasOrchestrationDb: Boolean(orchestration.openedDb),
      hasDispatchContexts: Boolean(orchestration.openedDb?.dispatchLookup.hasAnyDispatchContexts()),
      adoptPreAllocatedHandle: (leaf) => records.terminalHandles.adoptPreAllocated(leaf),
      issueHandle: (leaf) => records.issueHandle(leaf),
      deliverPendingMessagesForPty: (ptyId) => mail.deliverPendingMessagesForPty(ptyId)
    })
  }
}
