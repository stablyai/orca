import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

/** A History entry goes in like a paste: bracketed when the terminal asks for it, and never with Enter. */
export function sendTerminalHistoryText(
  controller: Pick<MobileSessionController, 'handlePaste'>,
  text: string
): void {
  void controller.handlePaste(text)
}
