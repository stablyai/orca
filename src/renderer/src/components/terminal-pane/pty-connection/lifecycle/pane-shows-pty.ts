import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** The pane is bound to this PTY, or it ended here and nothing replaced it, so its last output is still due. */
export function paneShowsPty(
  session: Pick<ConnectPanePtySession, 'transport' | 'handledExitPtyId'>,
  ptyId: string | null
): boolean {
  const current = session.transport.getPtyId()
  return (
    current === ptyId || (current === null && ptyId !== null && session.handledExitPtyId === ptyId)
  )
}
