// A terminal record's update re-composes main's panes that bind it when what they read of it changed.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { startedMainTerminalSurfaces, type SurfacesOwner } from './main-terminal-surfaces'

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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return undefined
  }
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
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
