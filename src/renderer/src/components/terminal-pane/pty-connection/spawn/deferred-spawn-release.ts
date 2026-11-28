import { showPaneStartFailure } from './main-pane-start-wait'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function releaseDeferredCwdFence(session: ConnectPanePtySession): void {
  if (!session.transport.getPtyId()) {
    session.transport.abandonPreconnectInput?.()
    try {
      session.deps.onDeferredCwdSpawnFailed?.()
    } catch {
      // Cleanup must not turn a settled spawn into an unhandled rejection.
    }
  }
}

/** Main runs this pane's start and gave none back: a window spawn would start a second terminal. */
export function refusesWindowSpawnForMainStart(session: ConnectPanePtySession): boolean {
  if (!session.windowSpawnFencedByMainStart) {
    return false
  }
  showPaneStartFailure(session, 'terminal_not_started')
  return true
}
