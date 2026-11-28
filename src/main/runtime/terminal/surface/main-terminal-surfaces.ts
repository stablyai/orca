import { captureMainTerminalPaneLookup, findMainTerminalPane } from './pty-pane-query'
// Publish main-owned workspace panes from Store layout changes, even without a window graph.

import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { MainPaneBinding } from './main-pane-verdict'
import type {
  RuntimeSyncWindowGraph,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withMainRowFacts } from '../../session-tabs/layout/main-session-tab-rows'
import { withMainTabOrder } from '../../session-tabs/layout/main-session-tab-order'
import { mobileSnapshotUnchanged } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import { TerminalSurfaceIndex, type MainTerminalSurfaces } from './terminal-surface-index'
import { composeMainTerminalSurfaces } from './main-terminal-surface-compose'

class MainSurfacePublisher {
  private readonly index: TerminalSurfaceIndex
  /** The window's last graph: its mount facts and the panes of workspaces main does not own. */
  private lastWindowGraph: { windowId: number; graph: RuntimeSyncWindowGraph } | null = null
  /** The main surfaces the last installed graph carried. */
  private installed: MainTerminalSurfaces | null = null
  private scheduled = false
  private forceNext = false
  private refreshNext = false

  constructor(private readonly host: MainTerminalSurfacesHost) {
    this.index = new TerminalSurfaceIndex({
      reads: host.reads,
      hostIds: () => host.store()?.getWorkspaceSessionHostIds?.() ?? [],
      homeHostId: host.homeHostId,
      savedSession: (hostId) => host.store()?.getWorkspaceSession?.(hostId) ?? null,
      generatedTitlesEnabled: () => host.store()?.getSettings?.().tabAutoGenerateTitle === true,
      onChanged: () => this.schedule({ refresh: true })
    })
  }

  /** The graph a publisher installs: main's panes in place of the window's for what main owns. */
  withMainSurfaces(windowId: number, graph: RuntimeSyncWindowGraph): RuntimeSyncWindowGraph {
    this.index.start()
    this.lastWindowGraph = { windowId, graph }
    this.installed = this.index.surfaces()
    const composed = composeMainTerminalSurfaces(
      graph,
      this.installed,
      this.host.registered,
      this.host.exited
    )
    // Main writes the rows of what it owns; a window frame for one is not read.
    const owned = this.installed.worktreeIds
    return graph.mobileSessionTabs?.some((rows) => owned.has(rows.worktree))
      ? {
          ...composed,
          mobileSessionTabs: graph.mobileSessionTabs.filter((rows) => !owned.has(rows.worktree))
        }
      : composed
  }

  savedSessionTabsOf(worktreeId: string): ReturnType<TerminalSurfaceIndex['sessionTabsOf']> {
    return this.index.sessionTabsOf(worktreeId)
  }

  /** Rows a writer stores, ordered and grouped as main's last projection has them: no read. */
  withMainOrder(written: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot {
    // Under the same client view main's own rows follow, or its recent tabs would undo theirs.
    const report = this.host.viewOf(written.worktree)
    const projected = this.index.lastSessionTabsOf(written.worktree, report?.view)
    return projected ? withMainTabOrder(written, projected) : written
  }

  /** Whether main writes the workspace's session.tabs rows (layout-owner builds). */
  writesRowsOf(worktreeId: string): boolean {
    return this.started && this.ownsWorkspace(worktreeId)
  }

  /** Main's rows for its workspaces (all, or those named): its layout under the winning client
   *  view, stamped in the held publication's epoch with the next version. */
  refreshOwnedRows(only?: Iterable<string>): void {
    const surfaces = this.index.surfaces()
    const held = this.host.heldRows()
    for (const worktreeId of only ?? surfaces.worktreeIds) {
      if (!surfaces.worktreeIds.has(worktreeId)) {
        continue
      }
      const report = this.host.viewOf(worktreeId)
      const projected = this.index.lastSessionTabsOf(worktreeId, report?.view)
      const previous = held.get(worktreeId)
      if (!projected || (!previous && projected.tabs.length === 0)) {
        continue
      }
      const rows = withMainRowFacts(projected, {
        windowView: report?.fromWindow ? report.view : null,
        held: previous,
        keepsRuntimePage: (row) => !!previous && this.host.keepsRuntimePage(previous, row),
        runtimePageIds: () => this.host.runtimePageIds(worktreeId),
        livePage: this.host.livePage
      })
      const instanceId = this.host.worktreeInstanceId(worktreeId)
      const next = this.host.fenceRows({
        ...rows,
        worktree: worktreeId,
        ...(instanceId ? { worktreeInstanceId: instanceId } : {}),
        publicationEpoch: this.host.publicationEpoch(previous?.publicationEpoch),
        snapshotVersion: (previous?.snapshotVersion ?? 0) + 1,
        ...(previous?.retiredTerminalSurfaces
          ? { retiredTerminalSurfaces: previous.retiredTerminalSurfaces }
          : {})
      })
      // A new publisher (window attached, reloaded or closed) re-stamps rows whose content is the same.
      if (!previous || !mobileSnapshotUnchanged(previous, next)) {
        this.host.replaceHeldRows(worktreeId, next)
      }
    }
  }

  /** The pane main's layout binds a terminal to, read fresh; null when no pane main owns holds it. */
  findPaneForPty(ptyId: string): { worktreeId: string; tabId: string; leafId: string } | null {
    const surfaces = this.index.surfaces()
    const terminal = this.host.registered(ptyId)
    return findMainTerminalPane(ptyId, surfaces.leaves, surfaces.paneFacts, terminal)
  }

  capturePaneLookup(): (
    ptyId: string
  ) => { worktreeId: string; tabId: string; leafId: string } | null {
    return captureMainTerminalPaneLookup(this.index.surfaces(), this.host.registered)
  }

  /** Return the main-owned binding; start/failure/sleep status prevents treating its stored terminal as live. */
  paneOf(tabId: string, leafId: string): MainPaneBinding | null {
    const surfaces = this.index.surfaces()
    const pane = surfaces.leaves.find((leaf) => leaf.tabId === tabId && leaf.leafId === leafId)
    const facts = surfaces.paneFacts.get(`${tabId}::${leafId}`)
    if (!pane || !facts) {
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
    return this.index.surfaces().leaves
  }

  /** Every workspace main lists the terminals of, read once for a batch of checks. */
  ownedWorkspaces(): ReadonlySet<string> {
    return this.index.surfaces().worktreeIds
  }

  /** Whether main lists the workspace's terminals. */
  ownsWorkspace(worktreeId: string): boolean {
    return this.index.surfaces().worktreeIds.has(worktreeId)
  }

  /** Every pane of a tab main owns, in pane order. */
  panesOfTab(tabId: string): { leafId: string; ptyId: string | null }[] {
    return this.index
      .surfaces()
      .leaves.filter((leaf) => leaf.tabId === tabId)
      .map(({ leafId, ptyId }) => ({ leafId, ptyId }))
  }

  /** Installs main's panes under the current authority, with that publisher's last mount facts. */
  republish(opts: { force?: boolean } = {}): void {
    const windowId = this.host.readyGraphPublisher()
    if (windowId === null || (!opts.force && this.index.surfaces() === this.installed)) {
      return
    }
    const last = this.lastWindowGraph?.windowId === windowId ? this.lastWindowGraph.graph : null
    // Only the terminal list: the window's session rows and grid sizes were taken when it sent them.
    this.host.publish(windowId, {
      tabs: last?.tabs ?? [],
      leaves: last?.leaves ?? [],
      ...(last?.mountedLeaves ? { mountedLeaves: last.mountedLeaves } : {})
    })
  }

  /** Whether the window shows or parks the tab: what a reader of "the renderer lists it" asks. */
  windowListsTab(tabId: string): boolean {
    const windowId = this.host.readyGraphPublisher()
    const last = this.lastWindowGraph?.windowId === windowId ? this.lastWindowGraph.graph : null
    return (
      !!last &&
      (last.tabs.some((tab) => tab.tabId === tabId) ||
        (last.mountedLeaves ?? []).some((leaf) => leaf.tabId === tabId))
    )
  }

  /** Whether a graph was installed; before that the index only answers queries. */
  get started(): boolean {
    return this.lastWindowGraph !== null
  }

  /** A terminal registered: main's panes reflect it now, in the same push, not at a later sync. */
  terminalRegistered(ptyId: string): void {
    this.index.invalidateRouting()
    if (!this.started) {
      return
    }
    // Registering can also move a workspace to its SSH partition, which changes main's panes.
    this.republish({ force: this.findPaneForPty(ptyId) !== null })
  }

  /** Whether any pane main's layout holds binds the id, whichever terminal holds it now. */
  bindsTerminal(ptyId: string): boolean {
    return this.index.surfaces().leaves.some((leaf) => leaf.ptyId === ptyId)
  }

  /** A pane's terminal came or went: its record changes with no layout change, so reinstall. */
  terminalChanged(): void {
    this.index.invalidateRouting()
    // A binding main made before its terminal connected reaches the held rows now.
    this.schedule({ force: true, refresh: true })
  }

  /** Deferred so a connected flip, noted inside syncWindowGraph's record update, cannot recurse into it. */
  private schedule(opts: { force?: boolean; refresh?: boolean } = {}): void {
    this.forceNext ||= opts.force === true
    this.refreshNext ||= opts.refresh === true
    if (this.scheduled) {
      return
    }
    this.scheduled = true
    queueMicrotask(() => {
      const { forceNext: force, refreshNext: refresh } = this
      this.scheduled = false
      this.forceNext = false
      this.refreshNext = false
      // Rows first: the republished graph's status members and title authority read them.
      if (refresh) {
        this.refreshOwnedRows()
      }
      this.republish({ force })
    })
  }
}

/** The runtime a publisher belongs to; any runtime instance, held weakly. */
export type SurfacesOwner = WeakKey

const byRuntime = new WeakMap<SurfacesOwner, MainSurfacePublisher>()

/** The runtime's publisher of main's panes, made on its first graph. */
export function mainTerminalSurfaces(
  runtime: SurfacesOwner,
  host: () => MainTerminalSurfacesHost
): MainSurfacePublisher {
  let state = byRuntime.get(runtime)
  if (!state) {
    state = new MainSurfacePublisher(host())
    byRuntime.set(runtime, state)
  }
  return state
}

/** The runtime's publisher when it has installed a graph; null before that. */
export function startedMainTerminalSurfaces(runtime: SurfacesOwner): MainSurfacePublisher | null {
  const state = byRuntime.get(runtime)
  return state?.started ? state : null
}

/** A terminal registered: routing may move, so the index re-reads it even before any graph. */
export function mainTerminalRegistered(runtime: SurfacesOwner, ptyId: string): void {
  byRuntime.get(runtime)?.terminalRegistered(ptyId)
}

/** Main graphs include headless panes; graph membership alone no longer proves the window lists a tab. */
export function windowListsTab(
  runtime: SurfacesOwner,
  tabs: ReadonlyMap<string, unknown>,
  tabId: string
): boolean {
  return startedMainTerminalSurfaces(runtime)?.windowListsTab(tabId) ?? tabs.has(tabId)
}

type PaneClaim = {
  tabId?: string | null
  paneKey?: string | null
  surfaceRecordedAtGraphSequence?: number
}

/** A terminal record's update with no pane claim: main's layout answers for the pane (L80). */
export function withoutPaneClaim<State extends PaneClaim>(
  state: State
): Omit<State, keyof PaneClaim> {
  const {
    tabId: _tabId,
    paneKey: _paneKey,
    surfaceRecordedAtGraphSequence: _stamp,
    ...rest
  } = state
  return rest
}

/** What main's composed panes read from a terminal record (terminalHoldsPane and liveness). */
export type MainPaneRecordFacts = {
  connected: boolean
  incarnationId: string | null
  worktreeId: string
}

/** The facts of a record before an update; undefined for a record not yet made. */
export function mainPaneRecordFacts(
  record: MainPaneRecordFacts | undefined
): MainPaneRecordFacts | undefined {
  return (
    record && {
      connected: record.connected,
      incarnationId: record.incarnationId,
      worktreeId: record.worktreeId
    }
  )
}

/** After record updates, recompose bound panes when connection, incarnation or workspace changed; unchanged refreshes do nothing. */
export function noteMainPaneRecordChange(
  runtime: SurfacesOwner,
  prior: MainPaneRecordFacts | undefined,
  next: MainPaneRecordFacts & { ptyId: string }
): void {
  if (
    prior &&
    prior.connected === next.connected &&
    prior.incarnationId === next.incarnationId &&
    prior.worktreeId === next.worktreeId
  ) {
    return
  }
  const surfaces = startedMainTerminalSurfaces(runtime)
  if (surfaces?.bindsTerminal(next.ptyId)) {
    surfaces.terminalChanged()
  }
}

/** Whether main's layout still holds the pane; null before main has published its panes. */
export function mainLayoutHoldsPane(runtime: SurfacesOwner, paneKey: string): boolean | null {
  const surfaces = startedMainTerminalSurfaces(runtime)
  const pane = parsePaneKey(paneKey)
  return surfaces && pane ? surfaces.paneOf(pane.tabId, pane.leafId) !== null : null
}

/** Whether another pane still holds an agent session: a terminal of it that has not exited, or no
 *  terminal at all, which switch-on holds only while main's layout still holds the pane. */
export function paneHoldsSession(
  runtime: SurfacesOwner,
  paneKey: string,
  panePtyIds: readonly string[],
  exited: (ptyId: string) => boolean
): boolean {
  if (panePtyIds.length > 0) {
    return panePtyIds.some((ptyId) => !exited(ptyId))
  }
  return !ORCA_LAYOUT_OWNER_IS_MAIN || mainLayoutHoldsPane(runtime, paneKey) !== false
}

/** Main-owned pane existence cannot prove process life; inventory/records decide. Paired-runtime workspaces retain window rules. */
export function mainDecidesLeafLiveness(runtime: SurfacesOwner, worktreeId: string): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && mainListsEveryPane(runtime, worktreeId)
}

/** Whether main lists the workspace's panes, so terminal.list shows every saved one. */
export function mainListsEveryPane(runtime: SurfacesOwner, worktreeId: string): boolean {
  return startedMainTerminalSurfaces(runtime)?.ownsWorkspace(worktreeId) === true
}

/** Include all main-bound terminals in worktree stops, even saved SSH ids not yet re-registered after restart. */
export function withMainBoundLeaves(
  runtime: SurfacesOwner,
  leaves: Iterable<{ worktreeId: string; ptyId: string | null }>
): { worktreeId: string; ptyId: string | null }[] {
  return [...leaves, ...(startedMainTerminalSurfaces(runtime)?.boundLeaves() ?? [])]
}
