import { startedMainTerminalSurfaces, type SurfacesOwner } from './main-terminal-surfaces'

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
