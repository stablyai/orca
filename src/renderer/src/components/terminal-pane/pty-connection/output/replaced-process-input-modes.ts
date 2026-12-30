import { PROCESS_BOUNDARY_GROUND } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type ReplacedProcessInputModes = {
  inputModeOwnerIncarnationId: string | null
  groundInputModesForNewProcess: () => void
  noteBoundProcessIncarnation: (incarnationId: string | null | undefined) => void
}

type ReplacedProcessInputModesSession = ReplacedProcessInputModes &
  Pick<ConnectPanePtySession, 'writeInputModeGround' | 'clearPaneMode2031State'>

/** A replaced process must not inherit the old one's input modes (#35559). */
export function bindReplacedProcessInputModes(session: ReplacedProcessInputModesSession): void {
  // The process whose input modes this xterm may still hold; null once grounded or never stamped.
  session.inputModeOwnerIncarnationId = null

  session.groundInputModesForNewProcess = (): void => {
    session.inputModeOwnerIncarnationId = null
    session.writeInputModeGround(PROCESS_BOUNDARY_GROUND)
    // The new process never subscribed to mode 2031; a reconnect catch-up would land in its input.
    session.clearPaneMode2031State()
  }

  // Call before the process's replay is written, so its own bytes re-arm only what it set.
  session.noteBoundProcessIncarnation = (incarnationId: string | null | undefined): void => {
    if (!incarnationId || incarnationId === session.inputModeOwnerIncarnationId) {
      return
    }
    if (session.inputModeOwnerIncarnationId !== null) {
      session.groundInputModesForNewProcess()
    }
    session.inputModeOwnerIncarnationId = incarnationId
  }
}
