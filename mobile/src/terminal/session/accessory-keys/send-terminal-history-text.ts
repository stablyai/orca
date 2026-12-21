import { translate } from '../../../i18n/mobile-i18n'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

export type TerminalHistorySendOptions = {
  /** Handle the user explicitly confirmed unbracketed multiline replay for; a switch revokes it. */
  readonly confirmedUnbracketedHandle?: string | null
}

export type TerminalHistorySendController = Pick<
  MobileSessionController,
  'activeHandle' | 'canSend' | 'handlePaste' | 'ptyModesRef' | 'showToast'
>

/** CR or LF turns into Enter on an unbracketed PTY, even when handlePaste sends enter: false. */
export function hasTerminalHistoryLineBreaks(text: string): boolean {
  return /[\r\n]/.test(text)
}

export function hasTrailingTerminalHistoryLineBreak(text: string): boolean {
  return /[\r\n]$/.test(text)
}

/** Normalize CRLF and bare CR to LF so previews render every line break visibly. */
export function formatTerminalHistoryPreviewText(text: string): string {
  return text.replace(/\r\n|\r/g, '\n')
}

/** Only an explicit DECSET 2004 true from the active PTY counts as bracketed; false and unknown do not. */
export function isActiveTerminalBracketedPaste(
  controller: Pick<MobileSessionController, 'activeHandle' | 'ptyModesRef'>
): boolean {
  const handle = controller.activeHandle
  return handle !== null && controller.ptyModesRef.current.get(handle)?.bracketedPasteMode === true
}

export function requiresUnbracketedMultilineConfirm(
  text: string,
  isBracketedPaste: boolean
): boolean {
  return !isBracketedPaste && hasTerminalHistoryLineBreaks(text)
}

/** A History entry goes in like a paste: bracketed when the terminal asks for it, and never with Enter. */
export function sendTerminalHistoryText(
  controller: TerminalHistorySendController,
  text: string,
  options?: TerminalHistorySendOptions
): boolean {
  // The connection can drop between picking an entry and the sheet finishing its close.
  if (!controller.canSend) {
    controller.showToast(translate('session.useTerminalPaste.pasteFailed', 'Paste failed'), 1500)
    return false
  }
  const confirmedForActiveHandle =
    controller.activeHandle !== null &&
    options?.confirmedUnbracketedHandle === controller.activeHandle
  // Defense in depth: never send unconfirmed line breaks if bracketed paste is off, unknown, or changed mid-close.
  if (
    !confirmedForActiveHandle &&
    requiresUnbracketedMultilineConfirm(text, isActiveTerminalBracketedPaste(controller))
  ) {
    controller.showToast(
      translate(
        'session.terminalHistory.unbracketedBlocked',
        'Not sent — review multiline entry before sending'
      ),
      2500
    )
    return false
  }
  void controller.handlePaste(text)
  return true
}
