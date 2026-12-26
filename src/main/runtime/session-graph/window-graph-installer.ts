import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { assertBrowserPageInventoryFrames } from '../session-tabs/inventory/mobile-session-inventory-base'
import { composedGraphDeltaOf } from '../terminal/surface/incremental-main-surface-composer'
import type { DesktopSessionFocusRuntime } from './desktop-session-focus-runtime'
import { FullGraphInstall } from './full-graph-install'
import { GraphInstallSettlement } from './graph-install-settlement'
import { GraphLeafTerminals } from './graph-leaf-terminals'
import type { AppliedGraph, IncomingWindowGraph } from './incoming-window-graph'
import { IncrementalGraphInstall } from './incremental-graph-install'
import { InstalledWindowGraph } from './installed-window-graph'
import { MainOwnershipWatch } from './main-ownership-watch'
import { assertUniqueRuntimeGraphTabIds } from './runtime-graph-tab-ids'
import type { WindowGraph, WindowGraphDeps } from './window-graph-contract'
import type { WindowGraphLifecycle } from './window-graph-lifecycle'
import type { WindowGraphSyncReplies } from './window-graph-sync-replies'

type GraphInstallOptions = Parameters<WindowGraph['installWindowGraph']>[2]

/** Who sent the graph, and the titles its window could resolve before it. */
type GraphPublisher = Pick<
  IncomingWindowGraph,
  | 'windowId'
  | 'rendererGraph'
  | 'rendererGeneration'
  | 'scopedTitleAuthority'
  | 'previousTitleAuthority'
>

/** Puts a graph a window sent into the runtime's records, by patching them when main knows what changed. */
export class WindowGraphInstaller {
  private readonly installed: InstalledWindowGraph
  private readonly incremental: IncrementalGraphInstall
  private readonly full: FullGraphInstall

  constructor(
    private readonly deps: WindowGraphDeps,
    private readonly lifecycle: WindowGraphLifecycle,
    private readonly replies: WindowGraphSyncReplies,
    desktopSessionFocus: DesktopSessionFocusRuntime
  ) {
    this.installed = new InstalledWindowGraph(deps)
    const leafTerminals = new GraphLeafTerminals(deps)
    const settlement = new GraphInstallSettlement(deps, lifecycle, desktopSessionFocus)
    this.incremental = new IncrementalGraphInstall(deps, this.installed, leafTerminals, settlement)
    this.full = new FullGraphInstall(deps, this.installed, leafTerminals, settlement)
  }

  install(
    windowId: number,
    rendererGraph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options: GraphInstallOptions
  ): Pick<AppliedGraph, 'activityDelta'> & {
    reply: ReturnType<WindowGraph['installWindowGraph']>
  } {
    const publisher = this.admit(windowId, rendererGraph, options)
    const { tabs } = this.deps
    // While this graph installs, writing a tab list first records who resolved its titles.
    const previousObserver = tabs.swapTitleAuthority(publisher.scopedTitleAuthority)
    let incoming: IncomingWindowGraph
    let applied: AppliedGraph
    try {
      incoming = this.compose(publisher, options)
      applied = this.incremental.tryInstall(incoming) ?? this.full.install(incoming)
    } finally {
      this.installed.leafRecords.takeProcesslessChanges()
      this.installed.leafRecords.clearPending()
      tabs.swapTitleAuthority(previousObserver)
    }
    const { graph } = incoming
    const { mobileSessionResyncWorktrees, activityDelta } = applied
    const reply = this.replies.build({ windowId, graph, options, mobileSessionResyncWorktrees })
    return { reply, activityDelta }
  }

  /** Throws for a window that may not publish now. */
  private admit(
    windowId: number,
    rendererGraph: IncomingWindowGraph['rendererGraph'],
    options: GraphInstallOptions
  ): GraphPublisher {
    // Reject duplicate bare tab ids before mutating authority/state or indexes could route PTYs to the wrong worktree.
    assertUniqueRuntimeGraphTabIds(rendererGraph.tabs)
    assertBrowserPageInventoryFrames(rendererGraph.mobileSessionTabs)
    const { graphAuthority } = this.deps.window
    const { sessionTitles } = this.deps.tabs
    const rendererGeneration = graphAuthority.admitPublisher(windowId, rendererGraph, (id) =>
      this.lifecycle.attachWindow(id)
    )
    const scopedTitleAuthority = sessionTitles.beginScoped(windowId, rendererGeneration)
    const previousTitleAuthority = scopedTitleAuthority ? null : sessionTitles.capture()
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      graphAuthority.noteHeadlessGraph(options?.permanentHeadless)
    }
    return {
      windowId,
      rendererGraph,
      rendererGeneration,
      scopedTitleAuthority,
      previousTitleAuthority
    }
  }

  private compose(publisher: GraphPublisher, options: GraphInstallOptions): IncomingWindowGraph {
    const { mainSurfaces, window, tabs } = this.deps
    const { windowId, rendererGraph, scopedTitleAuthority } = publisher
    const graph = tabs.withMainSurfaces(windowId, rendererGraph, options?.republishedByMain)
    const mainOwnership = new MainOwnershipWatch(
      () => mainSurfaces.started?.ownedWorkspaces() ?? null,
      scopedTitleAuthority
    )
    const grids = window.graphAuthority.recordGrids(windowId, graph, options?.republishedByMain)
    if (grids) {
      window.recordGrids(grids)
    }
    return {
      ...publisher,
      graph,
      graphDelta: composedGraphDeltaOf(graph),
      isAuthoritative: windowId === window.authoritativeWindowId,
      mainOwnership
    }
  }
}
