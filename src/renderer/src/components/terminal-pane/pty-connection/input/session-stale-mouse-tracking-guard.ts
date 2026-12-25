import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'
import { CONFIRMED_SHELL_MODE_RESET } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { createStaleMouseTrackingGuard } from './stale-mouse-tracking-guard'

export type StaleMouseTrackingSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'isForegroundTrackingAllowed' | 'writeInputModeGround'>

export function createSessionStaleMouseTrackingGuard(
  session: StaleMouseTrackingSession
): ReturnType<typeof createStaleMouseTrackingGuard> {
  return createStaleMouseTrackingGuard({
    getPtyId: () => session.transport.getPtyId(),
    mayBeStale: (ptyId) =>
      session.pane.terminal.modes.mouseTrackingMode !== 'none' &&
      // Remote hosts and WSL do not expose the proof.
      !isRemoteExecutionHostPtyId(ptyId) &&
      session.isForegroundTrackingAllowed(ptyId),
    confirmStale: (ptyId) => window.api.pty.confirmMouseTrackingStale(ptyId),
    resetInputModes: () => session.writeInputModeGround(CONFIRMED_SHELL_MODE_RESET)
  })
}
