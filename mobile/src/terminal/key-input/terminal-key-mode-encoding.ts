import {
  encodeModifyOtherKeysEnter,
  encodeTerminalCtrlEnter,
  encodeTerminalShiftEnter,
  TERMINAL_CSI_U_CTRL_ENTER_INPUT,
  TERMINAL_KITTY_ALT_ENTER_INPUT,
  TERMINAL_KITTY_SHIFT_ENTER_INPUT
} from '../../../../src/shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'
import type { TerminalModes } from '../webview/terminal-webview-contract'

// eslint-disable-next-line no-control-regex -- unmodified CSI cursor keys
const UNMODIFIED_CURSOR_KEY = /^\x1b\[([ABCDHF])$/

/** Encode a key the way desktop would for this pane's current modes and host. */
export function encodeTerminalKeyForModes(
  bytes: string,
  modes: TerminalModes | undefined,
  hostPlatform?: NodeJS.Platform,
  /** The pane runs on an SSH target, whose OS the phone never learns. */
  isSshWorkspace = false
): string {
  if (bytes === TERMINAL_KITTY_SHIFT_ENTER_INPUT) {
    return encodeTerminalShiftEnter({
      canSendCsiU: (modes?.kittyKeyboardFlags ?? 0) > 0,
      modifyOtherKeys: modes?.modifyOtherKeys ?? 0
    })
  }
  // Like desktop: Kitty panes keep xterm's CSI 13;3u, armed modifyOtherKeys gets CSI 27;3;13~, else ESC CR.
  if (bytes === TERMINAL_KITTY_ALT_ENTER_INPUT) {
    if ((modes?.kittyKeyboardFlags ?? 0) > 0) {
      return bytes
    }
    return encodeModifyOtherKeysEnter(modes?.modifyOtherKeys ?? 0, 3) ?? '\x1b\r'
  }
  if (bytes === TERMINAL_CSI_U_CTRL_ENTER_INPUT) {
    // A Windows host's pane may be ConPTY; an unknown host keeps CR, the pre-CSI-u behaviour.
    const conptyPossible = hostPlatform === undefined || hostPlatform === 'win32'
    return encodeTerminalCtrlEnter(!conptyPossible || (modes?.kittyKeyboardFlags ?? 0) > 0)
  }
  const cursorKey =
    (modes?.kittyKeyboardFlags ?? 0) === 0 ? UNMODIFIED_CURSOR_KEY.exec(bytes)?.[1] : undefined
  // Match desktop: DECCKM sends arrows, Home and End as SS3; a macOS host binds SS3 Home/End even without it.
  const sendsSs3 =
    modes?.applicationCursorKeysMode === true ||
    (hostPlatform === 'darwin' && !isSshWorkspace && (cursorKey === 'H' || cursorKey === 'F'))
  return cursorKey && sendsSs3 ? `\x1bO${cursorKey}` : bytes
}
