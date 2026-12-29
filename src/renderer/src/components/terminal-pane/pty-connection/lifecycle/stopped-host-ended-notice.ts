import { useAppStore } from '@/store'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

/** A real shutdown ends this window well before; one the user cancelled is never announced. */
const HOST_SHUTDOWN_GRACE_MS = 30_000

type StoppedHostPaneSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'handledExitPtyId' | 'waitTeardowns'>

/** Says that the shell ended if the computer that was shutting down is still up after a while. */
export function noticeEndedShellUnlessHostStops(
  session: StoppedHostPaneSession,
  ptyId: string
): void {
  const timer = setTimeout(() => {
    const currentPtyId = session.transport.getPtyId()
    if (
      session.disposed ||
      session.handledExitPtyId !== ptyId ||
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport ||
      (currentPtyId !== null && currentPtyId !== ptyId)
    ) {
      return
    }
    session.deps.onPaneProcessDied?.({
      paneId: session.pane.id,
      reason: 'ended',
      startup: null,
      ptyId,
      // Reattaches like a window reload: saved output, resumed agent, and the tab's other ended panes.
      reopen: () => useAppStore.getState().remountTerminalTabForRecovery(session.deps.tabId)
    })
  }, HOST_SHUTDOWN_GRACE_MS)
  session.waitTeardowns.push(() => clearTimeout(timer))
}
