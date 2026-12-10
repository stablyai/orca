// Publish main-owned workspace panes from Store layout changes, even without a window graph.

import {
  captureMainTerminalPaneLookup,
  findMainPaneForPty,
  mainBoundLeaves,
  mainLeavesBindingPty
} from './pty-pane-query'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import type { LayoutTab } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { MainPaneBinding } from './main-pane-verdict'
import type {
  RuntimeSyncWindowGraph,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MainSessionTabRows } from '../../session-tabs/layout/main-session-tab-rows'
import { withMainTabOrder } from '../../session-tabs/layout/main-session-tab-order'
import type { MainTerminalSurfaces, TerminalSurfaceIndex } from './terminal-surface-index'
import { findAssembledLeaf } from './terminal-surface-assembled'
import { IncrementalMainSurfaceComposer } from './incremental-main-surface-composer'
import { MainOwnedSessionRows } from './main-owned-session-rows'
import { verifyScheduledMainSurfaces } from './terminal-surface-oracle'
import { WindowMountContributions } from './window-mount-contributions'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { mergeDeferredSurfaceRefresh } from './deferred-surface-refresh'
import { createMainTerminalSurfaceIndex } from './main-terminal-surface-index-factory'

export class MainSurfacePublisher {
  private readonly index: TerminalSurfaceIndex
  /** Per-window mount and non-main surface contributions, merged incrementally across N windows. */
  private readonly contributions = new WindowMountContributions()
  private readonly composer = new IncrementalMainSurfaceComposer()
  private hasPublishedGraph = false
  /** The main surfaces the last installed graph carried. */
  private installed: MainTerminalSurfaces | null = null
  private scheduled = false
  private forceNext = false
  private refreshNext: 'all' | 'changed' | null = null
  /** Workspaces to re-row in full whatever else the next refresh skips. */
  private refreshAlso = new Set<string>()
  private readonly ownedRows: MainOwnedSessionRows

  constructor(private readonly host: MainTerminalSurfacesHost) {
    this.index = createMainTerminalSurfaceIndex(host, () => this.schedule({ refresh: 'changed' }))
    this.ownedRows = new MainOwnedSessionRows(this.index, host)
  }

  /** The graph a publisher installs: main's panes merged with every live window's mount facts. */
  withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph,
    republishedByMain = false
  ): RuntimeSyncWindowGraph {
    this.index.start()
    this.hasPublishedGraph = true
    if (!republishedByMain) {
      if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
        this.contributions.clear()
      } else {
        this.contributions.recordWindow(windowId, graph)
      }
    }
    this.installed = this.index.surfaces()
    // Installing now composes every current terminal registration/exit fact, satisfying prior forceNext.
    this.forceNext = false
    // Main writes the rows of what it owns; filter before compose so incremental graph deltas keep identity.
    const owned = this.installed.worktreeIds
    const filteredMobileSessionTabs = graph.mobileSessionTabs?.some((rows) =>
      owned.has(rows.worktree)
    )
      ? graph.mobileSessionTabs.filter((rows) => !owned.has(rows.worktree))
      : undefined
    const mergedInput: RuntimeSyncWindowGraph =
      windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? filteredMobileSessionTabs !== undefined
          ? { ...graph, mobileSessionTabs: filteredMobileSessionTabs }
          : graph
        : {
            ...graph,
            tabs: this.contributions.mergedTabs(),
            leaves: this.contributions.mergedLeaves(),
            ...(filteredMobileSessionTabs !== undefined
              ? { mobileSessionTabs: filteredMobileSessionTabs }
              : {})
          }
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      this.composer.reset()
    }
    return this.composer.compose(
      mergedInput,
      this.installed,
      this.host.registered,
      this.host.exited,
      this.contributions.mergedMounted
    )
  }

  /** Drops a closing or failed window's mount facts without touching other live windows. */
  dropWindow(windowId: number): boolean {
    return this.contributions.dropWindow(windowId)
  }

  /** Clears all desktop window contributions (e.g., when falling back to headless). */
  clearWindowContributions(): void {
    this.contributions.clear()
  }

  savedSessionTabsOf(worktreeId: string): ReturnType<TerminalSurfaceIndex['sessionTabsOf']> {
    return this.index.sessionTabsOf(worktreeId)
  }

  /** Rows a writer stores, ordered and grouped as main's last projection has them: no read. */
  withMainOrder(
    written: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ): RuntimeMobileSessionTabsSnapshot {
    // Under the same client view main's own rows follow, or its recent tabs would undo theirs.
    const projected =
      projectedOrder ??
      this.index.lastSessionTabsOf(written.worktree, this.host.viewOf(written.worktree)?.view)
    return projected ? withMainTabOrder(written, projected) : written
  }

  /** Whether main writes the workspace's session.tabs rows (layout-owner builds). */
  writesRowsOf(worktreeId: string): boolean {
    return this.started && this.ownsWorkspace(worktreeId)
  }

  /** Main's rows for its workspaces (all, or those named); `changedOnly` after a layout write. */
  refreshOwnedRows(only?: Iterable<string>, changedOnly = false): boolean {
    if (this.isSuppressedForQuit()) {
      this.refreshNext = mergeDeferredSurfaceRefresh(
        this.refreshNext,
        this.refreshAlso,
        only,
        changedOnly
      )
      return false
    }
    if (only === undefined && !changedOnly) {
      // An unconditional full refresh supersedes any already-queued row refresh.
      this.refreshNext = null
      this.refreshAlso.clear()
    }
    return this.ownedRows.refresh(only, changedOnly)
  }

  /** Re-arm one reconcile if row or surface refreshes were suppressed during an aborted quit. */
  resumeAfterQuitAborted(): void {
    if (
      !this.isSuppressedForQuit() &&
      (this.forceNext || this.refreshNext !== null || this.refreshAlso.size > 0)
    ) {
      this.schedule()
    }
  }

  /** Current projected surfaces object (reference identity moves only on layout/routing changes). */
  surfaces(): MainTerminalSurfaces {
    return this.index.surfaces()
  }

  /** The pane main's layout binds a terminal to, read fresh; null when no pane main owns holds it. */
  findPaneForPty(ptyId: string): { worktreeId: string; tabId: string; leafId: string } | null {
    return findMainPaneForPty(this.index.surfaces(), ptyId, this.host.registered(ptyId))
  }

  capturePaneLookup(): (
    ptyId: string
  ) => { worktreeId: string; tabId: string; leafId: string } | null {
    return captureMainTerminalPaneLookup(this.index.surfaces(), this.host.registered)
  }

  /** Return the main-owned binding; start/failure/sleep status prevents treating its stored terminal as live. */
  paneOf(tabId: string, leafId: string): MainPaneBinding | null {
    const surfaces = this.index.surfaces()
    const facts = surfaces.paneFacts.get(`${tabId}::${leafId}`)
    if (!facts) {
      return null
    }
    const fastLeaf = findAssembledLeaf(surfaces, tabId, leafId)
    const pane =
      fastLeaf !== undefined
        ? fastLeaf
        : surfaces.leaves.find((leaf) => leaf.tabId === tabId && leaf.leafId === leafId)
    if (!pane) {
      return null
    }
    const started = this.host.paneStartFact(`${tabId}:${leafId}`, facts.binding)
    const status = started?.status ?? (facts.sleeping ? 'sleeping' : null)
    return {
      ptyId: pane.ptyId,
      hasStatus: status !== null,
      starting: status === 'starting' || status === 'resuming'
    }
  }

  /** Main's panes with the terminals its layout binds, registered or not. */
  boundLeaves(): readonly { worktreeId: string; ptyId: string | null }[] {
    return mainBoundLeaves(this.index.surfaces())
  }

  /** Every workspace main lists the terminals of, read once for a batch of checks. */
  ownedWorkspaces(): ReadonlySet<string> {
    if (this.isSuppressedForQuit() && this.installed) {
      return this.installed.worktreeIds
    }
    return this.index.surfaces().worktreeIds
  }

  /** Whether main lists the workspace's terminals. */
  ownsWorkspace(worktreeId: string): boolean {
    return this.index.surfaces().worktreeIds.has(worktreeId)
  }

  /** Any tab main's layout holds in a workspace it owns, named by tab id or published session row id. */
  ownedTabOf(worktreeId: string, tabId: string): LayoutTab | null {
    this.index.surfaces()
    return this.index.ownedTabOf(worktreeId, tabId)
  }

  /** Every pane of a tab main owns, in pane order. */
  panesOfTab(tabId: string): { leafId: string; ptyId: string | null }[] {
    return this.index
      .surfaces()
      .leaves.filter((leaf) => leaf.tabId === tabId)
      .map(({ leafId, ptyId }) => ({ leafId, ptyId }))
  }

  /** Installs main's panes under the current authority, keeping every live window's mount facts. */
  republish(opts: { force?: boolean } = {}): void {
    if (this.isSuppressedForQuit()) {
      this.forceNext ||= opts.force === true
      return
    }
    const windowId = this.host.readyGraphPublisher()
    if (windowId === null || (!opts.force && this.index.surfaces() === this.installed)) {
      return
    }
    // Main's publish path sets republishedByMain so withMainSurfaces keeps the merged contributions intact.
    this.host.publish(windowId, {
      tabs: [],
      leaves: []
    })
  }

  /** Whether any live window shows or parks the tab: what a reader of "the renderer lists it" asks. */
  windowListsTab(tabId: string): boolean {
    return this.host.readyGraphPublisher() !== null && this.contributions.listsTab(tabId)
  }

  /** Whether a graph was installed; before that the index only answers queries. */
  get started(): boolean {
    return this.hasPublishedGraph
  }

  /** A terminal registered: main's panes reflect it now, in the same push, not at a later sync. */
  terminalRegistered(ptyId: string, worktreeId?: string): void {
    const scopeWorktree = worktreeId ?? this.host.registered(ptyId)?.worktreeId
    const scope = scopeWorktree ? [scopeWorktree] : undefined
    this.index.invalidateRouting(scope)
    this.host.reads()?.invalidateRoutes?.(scope)
    if (!this.started) {
      return
    }
    if (this.isSuppressedForQuit()) {
      this.forceNext = true
      return
    }
    const pane = this.findPaneForPty(ptyId)
    const surfacesChanged = this.index.surfaces() !== this.installed
    const alreadyBound =
      pane !== null &&
      !surfacesChanged &&
      !this.forceNext &&
      this.host.isLeafBoundToPty?.(pane.tabId, pane.leafId, ptyId) === true
    if (!surfacesChanged && (pane === null || alreadyBound)) {
      return
    }
    // Drain pending row refreshes before republishing synchronously so the queued microtask skips a second install.
    this.drainPendingRowRefreshes()
    // Registering can also move a workspace to its SSH partition, which changes main's panes.
    this.republish({ force: pane !== null && !alreadyBound })
  }

  /** The workspaces whose panes main's layout binds the terminal in. */
  workspacesBinding(ptyId: string): Set<string> {
    return new Set(
      mainLeavesBindingPty(this.index.surfaces(), ptyId).map((leaf) => leaf.worktreeId)
    )
  }

  /** A pane's terminal came or went: its record changes with no layout change, so reinstall.
   *  `worktreeIds`: the workspaces whose panes bind it; only their rows change (absent: every workspace). */
  terminalChanged(worktreeIds?: Iterable<string>): void {
    const scope = worktreeIds ? [...worktreeIds] : undefined
    this.index.invalidateRouting(scope)
    this.host.reads()?.invalidateRoutes?.(scope)
    // A binding main made before its terminal connected reaches the held rows now.
    if (!scope) {
      this.schedule({ force: true, refresh: 'all' })
      return
    }
    for (const worktreeId of scope) {
      this.refreshAlso.add(worktreeId)
    }
    this.schedule({ force: true })
  }

  private isSuppressedForQuit(): boolean {
    return ORCA_LAYOUT_OWNER_IS_MAIN && this.host.isQuitting?.() === true
  }

  private drainPendingRowRefreshes() {
    const refresh = this.refreshNext
    const also = this.refreshAlso
    this.refreshNext = null
    this.refreshAlso = new Set()
    let rowsChanged = false
    if (refresh) {
      rowsChanged = this.refreshOwnedRows(undefined, refresh === 'changed') || rowsChanged
    }
    if (also.size > 0 && refresh !== 'all') {
      rowsChanged = this.refreshOwnedRows(also) || rowsChanged
    }
    return { refresh, alsoCount: also.size, rowsChanged }
  }

  /** Deferred so a connected flip, noted inside syncWindowGraph's record update, cannot recurse into it.
   *  `refresh`: 'changed' after a layout write, which re-rows only workspaces whose inputs it changed. */
  private schedule(opts: { force?: boolean; refresh?: 'all' | 'changed' } = {}): void {
    this.forceNext ||= opts.force === true
    this.refreshNext = this.refreshNext === 'all' ? 'all' : (opts.refresh ?? this.refreshNext)
    if (this.scheduled || this.isSuppressedForQuit()) {
      return
    }
    this.scheduled = true
    queueMicrotask(() => {
      if (this.isSuppressedForQuit()) {
        this.scheduled = false
        return
      }
      const force = this.forceNext
      this.scheduled = false
      this.forceNext = false
      // Rows first: the republished graph's status members and title authority read them.
      const { refresh, alsoCount, rowsChanged } = this.drainPendingRowRefreshes()
      this.republish({ force: force || rowsChanged })
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        verifyScheduledMainSurfaces({
          refresh,
          alsoCount,
          force: force || rowsChanged,
          verifyOwnedRows: (ctx) => this.ownedRows.verifyAll(ctx),
          readyPublisher: this.host.readyGraphPublisher() !== null,
          installed: this.installed,
          freshSurfaces: () => this.index.surfaces()
        })
      }
    })
  }
}
