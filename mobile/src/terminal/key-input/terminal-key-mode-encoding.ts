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
// eslint-disable-next-line no-control-regex -- unmodified CSI Home/End
const UNMODIFIED_HOME_END_KEY = /^\x1b\[([HF])$/

/** Encode a key the way desktop would for this pane's current modes and host. */
export function encodeTerminalKeyForModes(
  bytes: string,
  modes: TerminalModes | undefined,
  hostPlatform?: NodeJS.Platform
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
  const kittyInactive = (modes?.kittyKeyboardFlags ?? 0) === 0
  // Match desktop: macOS /etc/zshrc and libedit bind terminfo's SS3 Home/End without enabling DECCKM.
  if (hostPlatform === 'darwin' && kittyInactive) {
    const homeEnd = UNMODIFIED_HOME_END_KEY.exec(bytes)
    if (homeEnd) {
      return `\x1bO${homeEnd[1]}`
    }
  }
  // Match xterm's legacy encoder: DECCKM sends unmodified arrows, Home and End as SS3; its Kitty encoder keeps CSI.
  const legacyApplicationCursor = modes?.applicationCursorKeysMode === true && kittyInactive
  const cursorKey = legacyApplicationCursor ? UNMODIFIED_CURSOR_KEY.exec(bytes) : null
  return cursorKey ? `\x1bO${cursorKey[1]}` : bytes
}
