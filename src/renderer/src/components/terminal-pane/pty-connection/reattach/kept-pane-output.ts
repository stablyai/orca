import {
  PROCESS_BOUNDARY_GROUND,
  RESET_AFTER_BYTE_GAP
} from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildFreshShellViewportBlankingSequence } from '#shared/terminal/viewport/terminal-fresh-shell-viewport'
import type { ReattachPayloadSession } from './reattach-payload-session'

/** Ends what the pane's ended program left on: full-screen view, colours, cursor and mouse modes. */
export function groundEndedPaneOutput(session: ReattachPayloadSession): void {
  session.writeInputModeGround(`${RESET_AFTER_BYTE_GAP}${PROCESS_BOUNDARY_GROUND}`)
}

/** Moves an ended pane's screen into scrollback before a paint. False for any other attach, which clears. */
export function scrollEndedPaneOutputAway(session: ReattachPayloadSession): boolean {
  if (session.mainStartAttach?.keepsOutput === undefined) {
    return false
  }
  groundEndedPaneOutput(session)
  session.writeReplayData(buildFreshShellViewportBlankingSequence(session.pane.terminal.rows))
  return true
}
