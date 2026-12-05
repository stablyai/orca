import { translate } from '../../../i18n/mobile-i18n'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

/** A History entry goes in like a paste: bracketed when the terminal asks for it, and never with Enter. */
export function sendTerminalHistoryText(
  controller: Pick<MobileSessionController, 'canSend' | 'handlePaste' | 'showToast'>,
  text: string
): void {
  // The connection can drop between picking an entry and the sheet finishing its close.
  if (!controller.canSend) {
    controller.showToast(translate('session.useTerminalPaste.pasteFailed', 'Paste failed'), 1500)
    return
  }
  void controller.handlePaste(text)
}
