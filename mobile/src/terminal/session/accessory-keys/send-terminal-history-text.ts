import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { translate } from '../../../i18n/mobile-i18n'

export type TerminalHistorySendOptions = {
  /** Handle the user explicitly confirmed unbracketed multiline replay for; a switch revokes it. */
  readonly confirmedUnbracketedHandle?: string | null
}

export type TerminalHistorySendController = {
  tabState: Pick<MobileSessionGroups['tabState'], 'activeHandle'>
  streams: Pick<MobileSessionGroups['streams'], 'ptyModesRef'>
  liveInput: Pick<MobileSessionGroups['liveInput'], 'canSend'>
  feedback: Pick<MobileSessionGroups['feedback'], 'showToast'>
  attachments: Pick<MobileSessionGroups['attachments'], 'handlePaste'>
}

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
  controller: Pick<TerminalHistorySendController, 'tabState' | 'streams'>
): boolean {
  const handle = controller.tabState.activeHandle
  return (
    handle !== null &&
    controller.streams.ptyModesRef.current.get(handle)?.bracketedPasteMode === true
  )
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
  if (!controller.liveInput.canSend) {
    controller.feedback.showToast(
      translate('session.useTerminalPaste.pasteFailed', 'Paste failed'),
      1500
    )
    return false
  }
  const confirmedForActiveHandle =
    controller.tabState.activeHandle !== null &&
    options?.confirmedUnbracketedHandle === controller.tabState.activeHandle
  // Defense in depth: never send unconfirmed line breaks if bracketed paste is off, unknown, or changed mid-close.
  if (
    !confirmedForActiveHandle &&
    requiresUnbracketedMultilineConfirm(text, isActiveTerminalBracketedPaste(controller))
  ) {
    controller.feedback.showToast(
      translate(
        'session.terminalHistory.unbracketedBlocked',
        'Not sent — review multiline entry before sending'
      ),
      2500
    )
    return false
  }
  void controller.attachments.handlePaste(text)
  return true
}
