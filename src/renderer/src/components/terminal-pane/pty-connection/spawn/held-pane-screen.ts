import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

// Clears the saved screen the hold painted so the restore below paints it once.
const CLEAR_HELD_SCREEN = '\x1b[0m\x1b[2J\x1b[3J\x1b[H'

export type HeldPaneSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'transportStreamGeneration' | 'writeReplayData' | 'waitTeardowns'>

/** Makes a pane read-only while it waits to reconnect, showing its saved screen meanwhile. */
export function holdPaneScreen(session: HeldPaneSession): {
  /** Ends the hold; false when the pane has moved on and must not reconnect. */
  release: () => boolean
  paintSavedScreen: (sessionId: string) => void
} {
  const generation = session.transportStreamGeneration
  const terminal = session.pane.terminal
  const isCurrent = (): boolean =>
    !session.disposed &&
    generation === session.transportStreamGeneration &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport
  let held = true
  let paintedScreen = false
  // Nothing backs this pane, so keystrokes have nowhere to go.
  terminal.options.disableStdin = true
  return {
    release: () => {
      held = false
      if (!isCurrent()) {
        return false
      }
      terminal.options.disableStdin = false
      if (paintedScreen) {
        session.writeReplayData(CLEAR_HELD_SCREEN)
      }
      return true
    },
    paintSavedScreen: (sessionId) => {
      void window.api.pty
        .readNewerDaemonHeldScreen(sessionId)
        .catch(() => null)
        .then((screen) => {
          if (screen && held && isCurrent()) {
            paintedScreen = true
            session.writeReplayData(screen.scrollback)
          }
        })
    }
  }
}
