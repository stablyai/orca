import type { Late } from '../../parts/late'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { MainPaneRecordFacts } from './main-pane-record-change'
import type { MainSurfacePublisher } from './main-terminal-surface-publisher'

/** The terminal panes main publishes from the saved layouts, with or without a window. */
export type MainSurfaces = {
  /** The publisher once a graph was installed; null before that. */
  readonly started: MainSurfacePublisher | null

  /** The publisher, made on first use: its index answers queries even before any graph. */
  publisher(): MainSurfacePublisher
  /** Whether main lists the workspace's panes, so `terminal.list` shows every saved one. */
  ownsWorkspace(worktreeId: string): boolean
  /** The terminals main's layout binds in the pane; null while there is no publisher. */
  ptysForPane(paneKey: string): readonly string[] | null
  /** `ptysForPane` over one snapshot of the layout, for a pass over many panes. */
  capturePtysForPane(): (paneKey: string) => readonly string[] | null
  /** Whether a pane main owns holds the terminal now: its workspace and stamped incarnation match. */
  holdsTerminal(ptyId: string): boolean
  /** Whether a pane main owns holds the terminal, and nothing certified its end or lost its host. */
  bindsUnendedTerminal(
    ptyId: string,
    recorded: { verdict: { status: string } } | undefined
  ): boolean
  /** Whether another pane still holds an agent session: a terminal of it that has not exited, or no
   *  terminal at all, unless main's layout no longer holds the pane. */
  paneHoldsSession(
    paneKey: string,
    panePtyIds: readonly string[],
    exited: (ptyId: string) => boolean
  ): boolean
  /** Adds every terminal main binds, even saved SSH ids not yet registered again after a restart. */
  withBoundLeaves(
    leaves: Iterable<{ worktreeId: string; ptyId: string | null }>
  ): { worktreeId: string; ptyId: string | null }[]

  /** Routing may move with a registration, so the index reads it again even before any graph. */
  terminalRegistered(ptyId: string, worktreeId?: string): void
  /** Composes the bound panes again when the connection, incarnation or workspace changed. */
  terminalRecordChanged(
    prior: MainPaneRecordFacts | undefined,
    next: MainPaneRecordFacts & { ptyId: string }
  ): void
  resumeAfterQuitAborted(): void
}

export type MainSurfacesDeps = {
  tabs: Late<SessionTabLists, 'mainSurfacesHost'>
}
