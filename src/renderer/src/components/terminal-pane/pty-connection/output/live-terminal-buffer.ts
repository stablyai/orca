import {
  installTerminalLiveScrollbackRestore,
  type TerminalLiveScrollbackRestore
} from '@/lib/pane-manager/terminal-scroll/terminal-live-scrollback-restore'
import { isTerminalOnAlternateScreen } from '@/lib/pane-manager/terminal-output/terminal-output-screen'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type LiveTerminalBuffer = {
  liveScrollbackRestore: TerminalLiveScrollbackRestore | null
  isPaneOnAlternateScreen: () => boolean
}

export function bindLiveTerminalBuffer(
  session: LiveTerminalBuffer & Pick<ConnectPanePtySession, 'pane'>
): void {
  // Observe CSI 3 J inside xterm parse so split redraws report once with current rows already applied.
  session.liveScrollbackRestore?.dispose()
  session.liveScrollbackRestore = installTerminalLiveScrollbackRestore(session.pane.terminal)

  // Switch buffers only on mismatch: repeated ?1049 still restores cursor and swaps Kitty slots. Count unparsed writes instead of draining, which can stall recovery and break cancellation.
  session.isPaneOnAlternateScreen = function (): boolean {
    return isTerminalOnAlternateScreen(session.pane.terminal)
  }
}
