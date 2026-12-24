import type { TerminalShortcutAction, TerminalShortcutEvent } from './terminal-shortcut-policy'

type TerminalHomeEndContext = {
  isMac: boolean
  isMacTerminalHost: () => boolean
  isLocalWindowsConptyPane?: () => boolean
  getKittyKeyboardFlags?: () => number
  isAlternateScreen?: () => boolean
}

/** Resolve Cmd+Home/End, Shift+Home/End, and macOS bare Home/End before xterm's legacy CSI encoding. */
export function resolveTerminalHomeEndAction(
  event: TerminalShortcutEvent,
  context: TerminalHomeEndContext
): Extract<TerminalShortcutAction, { type: 'sendInput' } | { type: 'scrollViewport' }> | null {
  if (event.key !== 'Home' && event.key !== 'End') {
    return null
  }
  const isHome = event.key === 'Home'
  // Why: macOS users expect Cmd+Home/End to scroll scrollback, not write CSI 1;9H/F to the shell.
  if (context.isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    return { type: 'scrollViewport', position: isHome ? 'top' : 'bottom' }
  }
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.isComposing ||
    event.keyCode === 229
  ) {
    return null
  }
  if (event.shiftKey) {
    // Why: mirror xterm's Shift+PageUp/Down scrollback nav in normal buffer; preserve Shift+Home/End in alt-screen TUIs and ConPTY selection.
    if (!context.isAlternateScreen?.() && !context.isLocalWindowsConptyPane?.()) {
      return { type: 'scrollViewport', position: isHome ? 'top' : 'bottom' }
    }
    return null
  }
  // Why: xterm-256color defines khome=\eOH / kend=\eOF; macOS /etc/zshrc and libedit (python3) bind those without smkx, so CSI H/F rings bell.
  if ((context.getKittyKeyboardFlags?.() ?? 0) === 0 && context.isMacTerminalHost()) {
    return { type: 'sendInput', data: isHome ? '\x1bOH' : '\x1bOF' }
  }
  return null
}
