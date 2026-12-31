import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'
import {
  installPaneAgentCompletion,
  type PaneAgentCompletionSession
} from '../agent-identity/pane-agent-completion'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** A real shutdown ends this window well before; one the user cancelled is never announced. */
const HOST_SHUTDOWN_GRACE_MS = 30_000

type StoppedHostPaneSession = DeferredSessionReattachConnectSession &
  PaneAgentCompletionSession &
  Pick<
    ConnectPanePtySession,
    'handledExitPtyId' | 'waitTeardowns' | 'hiddenRestore' | 'restoreFlood'
  >

/**
 * Says that the shell ended if the computer that was shutting down is still up after a while. Shows
 * the pane's next terminal instead once main starts one, as for a phone that opens the pane.
 */
export function noticeEndedShellUnlessHostStops(
  session: StoppedHostPaneSession,
  ptyId: string
): void {
  // The last save can be seconds behind the pane, but a hidden pane can miss output.
  const keepsOutput =
    shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) &&
    !session.hiddenRestore.needed &&
    session.hiddenRestore.inFlight === null &&
    !session.restoreFlood.repaintPending
  const isStillEnded = (): boolean => {
    const currentPtyId = session.transport.getPtyId()
    return (
      !session.disposed &&
      session.handledExitPtyId === ptyId &&
      session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
      (currentPtyId === null || currentPtyId === ptyId)
    )
  }
  const startStatus = () =>
    useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status
  const isStart = (status: ReturnType<typeof startStatus>): boolean =>
    status === 'starting' || status === 'resuming'
  let isStarting = isStart(startStatus())
  // The next terminal may take the ended one's id, so only main's start tells them apart.
  const stopWatching = subscribeAppStoreKeys(['terminalPaneStartsByPaneKey'], () => {
    const status = startStatus()
    const hasStarted = isStarting && status === undefined
    isStarting = isStart(status)
    const { deps, pane } = session
    const startedPtyId =
      hasStarted && isStillEnded()
        ? useAppStore.getState().terminalLayoutsByTabId[deps.tabId]?.ptyIdsByLeafId?.[pane.leafId]
        : null
    if (startedPtyId) {
      stopWatching()
      clearTimeout(timer)
      deps.clearPaneProcessExit?.(pane.id, ptyId)
      // The exit ended it for good, and the next terminal's agents need one.
      installPaneAgentCompletion(session)
      // This pane alone: nobody here asked, so the tab's other panes and open dialogs stay as they are.
      startDeferredSessionReattach(session, startedPtyId, { afterMainStart: true, keepsOutput })
    }
  })
  const timer = setTimeout(() => {
    if (isStillEnded()) {
      session.deps.onPaneProcessDied?.({
        paneId: session.pane.id,
        reason: 'ended',
        startup: null,
        ptyId,
        // Reattaches like a window reload: saved output, resumed agent, and the tab's other ended panes.
        reopen: () => void useAppStore.getState().remountTerminalTabForRecovery(session.deps.tabId)
      })
    }
  }, HOST_SHUTDOWN_GRACE_MS)
  session.waitTeardowns.push(stopWatching, () => clearTimeout(timer))
}
