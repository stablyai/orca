import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** Shows a refused pane's saved text from this computer's terminal history; starts nothing. */
export async function paintSavedScreen(
  session: Pick<ConnectPanePtySession, 'writeReplayData'>,
  sessionId: string,
  isCurrent: () => boolean
): Promise<void> {
  const screen = await window.api.pty.readNewerDaemonHeldScreen(sessionId).catch(() => null)
  if (screen && isCurrent()) {
    session.writeReplayData(screen.scrollback)
  }
}
