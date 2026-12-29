import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

/** A real shutdown ends this window well before; one the user cancelled is never announced. */
const HOST_SHUTDOWN_GRACE_MS = 30_000

type StoppedHostPaneSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'handledExitPtyId' | 'waitTeardowns'>

/**
 * Says that the shell ended if the computer that was shutting down is still up after a while. Shows
 * the pane's next terminal instead once main starts one, as for a phone that opens the pane.
 */
export function noticeEndedShellUnlessHostStops(
  session: StoppedHostPaneSession,
  ptyId: string
): void {
  const isStillEnded = (): boolean => {
    const currentPtyId = session.transport.getPtyId()
    return (
      !session.disposed &&
      session.handledExitPtyId === ptyId &&
      session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
      (currentPtyId === null || currentPtyId === ptyId)
    )
  }
  // Reattaches like a window reload: saved output, resumed agent, and the tab's other ended panes.
  const reopen = (): void =>
    void useAppStore.getState().remountTerminalTabForRecovery(session.deps.tabId)
  let isStarting = false
  // The next terminal may take the ended one's id, so only main's start tells them apart.
  const stopWatching = subscribeAppStoreKeys(['terminalPaneStartsByPaneKey'], () => {
    const status = useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status
    const hasStarted = isStarting && status === undefined
    isStarting = status === 'starting' || status === 'resuming'
    if (hasStarted && isStillEnded()) {
      clearTimeout(timer)
      session.deps.clearPaneProcessExit?.(session.pane.id, ptyId)
      reopen()
    }
  })
  const timer = setTimeout(() => {
    if (isStillEnded()) {
      session.deps.onPaneProcessDied?.({
        paneId: session.pane.id,
        reason: 'ended',
        startup: null,
        ptyId,
        reopen
      })
    }
  }, HOST_SHUTDOWN_GRACE_MS)
  session.waitTeardowns.push(stopWatching, () => clearTimeout(timer))
}
