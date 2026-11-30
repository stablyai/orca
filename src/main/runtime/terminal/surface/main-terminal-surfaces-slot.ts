// Leaf registry for main-owned terminal surfaces so switch-off callers never pull TerminalSurfaceIndex or old-client codecs.
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutTab } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { MainPaneBinding } from './main-pane-verdict'
import type {
  RuntimeSyncWindowGraph,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalSurfaceIndex } from './terminal-surface-index'

/** Structural view of MainSurfacePublisher used by leaf readers without statically importing the publisher implementation. */
export type MainTerminalSurfacesPublisher = {
  withMainSurfaces(windowId: number, graph: RuntimeSyncWindowGraph): RuntimeSyncWindowGraph
  savedSessionTabsOf(worktreeId: string): ReturnType<TerminalSurfaceIndex['sessionTabsOf']>
  withMainOrder(written: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot
  writesRowsOf(worktreeId: string): boolean
  refreshOwnedRows(only?: Iterable<string>, changedOnly?: boolean): void
  findPaneForPty(ptyId: string): { worktreeId: string; tabId: string; leafId: string } | null
  capturePaneLookup(): (
    ptyId: string
  ) => { worktreeId: string; tabId: string; leafId: string } | null
  paneOf(tabId: string, leafId: string): MainPaneBinding | null
  boundLeaves(): readonly { worktreeId: string; ptyId: string | null }[]
  ownedWorkspaces(): ReadonlySet<string>
  ownsWorkspace(worktreeId: string): boolean
  ownedTabOf(worktreeId: string, tabId: string): LayoutTab | null
  panesOfTab(tabId: string): { leafId: string; ptyId: string | null }[]
  republish(opts?: { force?: boolean }): void
  windowListsTab(tabId: string): boolean
  readonly started: boolean
  terminalRegistered(ptyId: string): void
  workspacesBinding(ptyId: string): Set<string>
  terminalChanged(worktreeIds?: Iterable<string>): void
}

/** The runtime a publisher belongs to; any runtime instance, held weakly. */
export type SurfacesOwner = WeakKey

const byRuntime = new WeakMap<SurfacesOwner, MainTerminalSurfacesPublisher>()

export function getOrCreateMainTerminalSurfaces(
  runtime: SurfacesOwner,
  create: () => MainTerminalSurfacesPublisher
): MainTerminalSurfacesPublisher {
  let state = byRuntime.get(runtime)
  if (!state) {
    state = create()
    byRuntime.set(runtime, state)
  }
  return state
}

/** The runtime's publisher when it has installed a graph; null before that. */
export function startedMainTerminalSurfaces(
  runtime: SurfacesOwner
): MainTerminalSurfacesPublisher | null {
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
  const bound = surfaces?.workspacesBinding(next.ptyId)
  if (surfaces && bound?.size) {
    surfaces.terminalChanged(prior ? [...bound, prior.worktreeId, next.worktreeId] : bound)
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
