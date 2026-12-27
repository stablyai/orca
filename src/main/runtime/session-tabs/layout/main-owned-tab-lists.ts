import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ScopedTitleAuthorityObserver } from '../../construction/runtime-session-state-types'
import { createMainRowExternalChangeReader } from '../../terminal/surface/main-owned-session-rows'
import type { MainTerminalSurfacesHost } from '../../terminal/surface/main-terminal-surfaces-host'
import type { HeldTabLists } from '../publication/held-tab-lists'
import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'
import type { HeadlessMobileTabPreservation } from '../restoration/mobile-session-preservation'
import {
  mainSurfacesHost,
  type MainSurfacesHostDeps,
  type MainWrittenRows
} from './main-surfaces-host'

type WindowReport = RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph

type MainOwnedTabListSources = {
  readonly lists: HeldTabLists
  readonly preservation: HeadlessMobileTabPreservation
  titleAuthority(): ScopedTitleAuthorityObserver | null
  scheduleChanged(worktreeId: string): void
}

/** The tab lists main writes from its own layout, whatever the windows publish. */
export class MainOwnedTabLists {
  private readExternalChanges: ReturnType<typeof createMainRowExternalChangeReader> | null = null

  constructor(
    private readonly deps: MainSurfacesHostDeps,
    private readonly sources: MainOwnedTabListSources
  ) {}

  /** What main's panes and rows are built from. */
  surfacesHost(): MainTerminalSurfacesHost {
    return mainSurfacesHost(this.deps, this.writtenRows())
  }

  /** The window's graph with main's own panes merged across all live windows. */
  withMainSurfaces(
    windowId: number,
    graph: WindowReport,
    republishedByMain: boolean
  ): RuntimeSyncWindowGraph {
    const ownedBefore = this.sources.titleAuthority() ? this.startedOwnership() : null
    const composed = this.deps.mainSurfaces
      .publisher()
      .withMainSurfaces(windowId, graph, republishedByMain)
    if (ownedBefore) {
      this.sources
        .titleAuthority()
        ?.recordOwnershipChange(ownedBefore, this.deps.mainSurfaces.publisher().ownedWorkspaces())
    }
    if (!republishedByMain && windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      this.followWindowViews(windowId, graph)
    }
    return composed
  }

  /** Whose lists main writes, as of now: a pass over many lists takes it once. */
  captureOwnership(): (worktreeId: string) => boolean {
    const owned = this.startedOwnership()
    return owned ? (worktreeId) => owned.has(worktreeId) : () => false
  }

  /** The epoch main's rows go out under: the authoritative window's generation, else a headless epoch
   *  (headless activation reads that prefix), kept stable across N windows while authority stays the same. */
  rowsEpoch(previous: string | undefined): string {
    const { graphAuthority } = this.deps.window
    const generation = graphAuthority.hasHostWindow() ? this.authoritativeGeneration() : null
    if (generation) {
      return generation
    }
    return previous && isHeadlessBuiltPublication(previous)
      ? previous
      : `headless:${Date.now().toString(36)}`
  }

  /** An authoritative generation change seeds/restamps every list main writes, while incremental
   *  reports and secondary windows touch only their changed workspaces. */
  private followWindowViews(windowId: number, graph: WindowReport): void {
    const { window } = this.deps
    const { reset, changedWorkspaces } = window.graphAuthority.publishers.views.recordWindow(
      windowId,
      this.generationOf(windowId, graph),
      graph.viewByWorkspace
    )
    if (reset && windowId === window.authoritativeWindowId) {
      this.deps.mainSurfaces.publisher().refreshOwnedRows(undefined)
    } else if (changedWorkspaces.length > 0) {
      this.deps.mainSurfaces.publisher().refreshOwnedRows(changedWorkspaces)
    }
  }

  private generationOf(windowId: number, graph: WindowReport): string | null {
    if ('rendererGeneration' in graph && typeof graph.rendererGeneration === 'string') {
      return graph.rendererGeneration
    }
    const { graphAuthority, authoritativeWindowId } = this.deps.window
    return (
      graphAuthority.publishers.get(windowId)?.rendererGeneration ??
      (windowId === authoritativeWindowId ? graphAuthority.rendererGeneration : null)
    )
  }

  private authoritativeGeneration(): string | null {
    const { graphAuthority, authoritativeWindowId } = this.deps.window
    return (
      graphAuthority.publishers.views.generationOf(authoritativeWindowId) ??
      graphAuthority.rendererGeneration
    )
  }

  private startedOwnership(): ReadonlySet<string> | null {
    return this.deps.mainSurfaces.started?.ownedWorkspaces() ?? null
  }

  private writtenRows(): MainWrittenRows {
    const { lists, preservation } = this.sources
    return {
      held: lists.byWorkspace,
      replaceHeldRows: (worktreeId, next, projectedOrder) => {
        const before = lists.byWorkspace.get(worktreeId)
        // A store that keeps the rows it holds has nothing new for clients.
        const changed = lists.store(worktreeId, next, projectedOrder) !== before
        if (changed) {
          this.sources.scheduleChanged(worktreeId)
        }
        return changed
      },
      publicationEpoch: (previous) => this.rowsEpoch(previous),
      keepsRuntimePage: (held, row) => preservation.keeps(held, row),
      externalRowChanges: (since) => this.externalChanges(since)
    }
  }

  private externalChanges(since: unknown) {
    const { graphAuthority } = this.deps.window
    this.readExternalChanges ??= createMainRowExternalChangeReader({
      store: () => this.deps.host.store,
      viewReports: graphAuthority.publishers.views,
      heldRows: this.sources.lists.byWorkspace,
      hasHostWindow: () => graphAuthority.hasHostWindow(),
      rendererGeneration: () => this.authoritativeGeneration()
    })
    return this.readExternalChanges(since)
  }
}
