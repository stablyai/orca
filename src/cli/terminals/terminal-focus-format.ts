import type { RuntimeTerminalFocus } from '../../shared/terminal/runtime/runtime-terminal-contracts'

/** `terminal switch --here` adds whether this machine's window showed the terminal. */
export type TerminalFocusResult = { focus: RuntimeTerminalFocus & { revealedHere?: boolean } }

export function formatTerminalFocus(result: TerminalFocusResult): string {
  if (result.focus.revealedHere !== undefined) {
    return result.focus.revealedHere
      ? `Showed terminal ${result.focus.handle} on this machine.`
      : `Could not show terminal ${result.focus.handle} on this machine: this machine's Orca window did not confirm it.`
  }
  if (result.focus.navigated === false) {
    return `Focus request for terminal ${result.focus.handle} was not confirmed.`
  }
  return `Requested focus for terminal ${result.focus.handle}.`
}
