import type { Terminal } from '@xterm/xterm'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { readPendingXtermWrites } from './xterm-pending-writes'

/** The screen the terminal will be on once every write already submitted to xterm has parsed. */
export function isTerminalOnAlternateScreen(terminal: Pick<Terminal, 'buffer'>): boolean {
  const pendingScreen = new TerminalKittyKeyboardModeTracker({ kittyKeyboard: false })
  for (const data of readPendingXtermWrites(terminal)) {
    if (typeof data === 'string') {
      pendingScreen.scan(data)
    }
  }
  return pendingScreen.hasObservedAlternateScreenSwitch
    ? pendingScreen.isAlternateScreen
    : terminal.buffer.active.type === 'alternate'
}
