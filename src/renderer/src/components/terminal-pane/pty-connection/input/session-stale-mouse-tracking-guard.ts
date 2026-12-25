import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'
import { CONFIRMED_SHELL_MODE_RESET } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { createStaleMouseTrackingGuard } from './stale-mouse-tracking-guard'

export type StaleMouseTrackingSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'isForegroundTrackingAllowed' | 'shellReportsCommandEnd' | 'writeInputModeGround'
  >

export function createSessionStaleMouseTrackingGuard(
  session: StaleMouseTrackingSession
): ReturnType<typeof createStaleMouseTrackingGuard> {
  return createStaleMouseTrackingGuard({
    getPtyId: () => session.transport.getPtyId(),
    mayBeStale: (ptyId) =>
      session.pane.terminal.modes.mouseTrackingMode !== 'none' &&
      // The daemon resets after OSC 133;D, so tracking armed there may be the shell's own.
      !session.shellReportsCommandEnd &&
      // Remote hosts and WSL do not expose the proof.
      !isRemoteExecutionHostPtyId(ptyId) &&
      session.isForegroundTrackingAllowed(ptyId),
    confirmShellForeground: (ptyId) => window.api.pty.confirmShellForeground(ptyId),
    resetInputModes: () => session.writeInputModeGround(CONFIRMED_SHELL_MODE_RESET)
  })
}
