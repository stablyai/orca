import type { Terminal } from '@xterm/xterm'
import {
  getLayoutBaseCharacterForCode,
  getLayoutCharacterForCode
} from '@/lib/keyboard-layout/layout-base-character'

// Repair Windows Ctrl+Alt misclassification as AltGr (#8734), leaving byte encoding to xterm’s protocol-aware service.
type ThirdLevelShiftBrowserInfo = { isWindows?: boolean }

type ThirdLevelShiftKeyboardEvent = Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey'> & {
  type?: string
  key?: string
  code?: string
  shiftKey?: boolean
  getModifierState?: (keyArg: string) => boolean
}

type TerminalWithThirdLevelShift = {
  _core?: {
    element?: HTMLElement | null
    updateCursorStyle?: (event: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey'>) => void
    _keyUp?: (event: KeyboardEvent) => void
    _keyDownSeen?: boolean
    _keyPressHandled?: boolean
    _customKeyEventHandler?: (event: KeyboardEvent) => boolean
    _isThirdLevelShift?: (
      browser: ThirdLevelShiftBrowserInfo,
      event: ThirdLevelShiftKeyboardEvent
    ) => boolean
  }
}

const US_UNSHIFTED_CHAR_BY_CODE: ReadonlyMap<string, string> = new Map([
  ['Minus', '-'],
  ['Equal', '='],
  ['BracketLeft', '['],
  ['BracketRight', ']'],
  ['Backslash', '\\'],
  ['Semicolon', ';'],
  ['Quote', "'"],
  ['Backquote', '`'],
  ['Comma', ','],
  ['Period', '.'],
  ['Slash', '/']
])

/** Windows Left Ctrl+Left Alt emulates AltGr without Chromium setting AltGraph (#38597). */
function isWindowsCtrlAltComposedText(event: ThirdLevelShiftKeyboardEvent): boolean {
  if (event.type === 'keypress' || event.key === 'Dead') {
    return true
  }
  if (!event.key || [...event.key].length !== 1) {
    return false
  }
  const codePoint = event.key.codePointAt(0)
  if (codePoint === undefined || codePoint < 0x20) {
    return false
  }
  if (!event.code) {
    return codePoint >= 0x80
  }
  if (event.shiftKey) {
    const shifted = getLayoutCharacterForCode(event.code, true)
    if (shifted !== undefined) {
      return event.code.startsWith('Key')
        ? event.key.toLowerCase() !== shifted.toLowerCase()
        : event.key !== shifted
    }
    return event.code.startsWith('Key') ? !/^[a-z]$/i.test(event.key) : codePoint >= 0x80
  }
  const base = getLayoutBaseCharacterForCode(event.code)
  if (base !== undefined) {
    return event.code.startsWith('Key')
      ? event.key.toLowerCase() !== base.toLowerCase()
      : event.key !== base
  }
  if (/^Key[A-Z]$/.test(event.code)) {
    return !/^[a-z]$/i.test(event.key)
  }
  if (/^Digit[0-9]$/.test(event.code)) {
    return event.key !== event.code.slice(5)
  }
  const usBase = US_UNSHIFTED_CHAR_BY_CODE.get(event.code)
  return usBase !== undefined ? event.key !== usBase : codePoint >= 0x80
}

/** Genuine Windows Ctrl+Alt must reach xterm encoders without hijacking Left Ctrl+Left Alt AltGr emulation. */
export function isGenuineWindowsCtrlAltChord(event: ThirdLevelShiftKeyboardEvent): boolean {
  return (
    event.ctrlKey &&
    event.altKey &&
    !event.metaKey &&
    event.getModifierState?.('AltGraph') !== true &&
    !isWindowsCtrlAltComposedText(event)
  )
}

/** Returns whether this client's AltGraph modifier state is trustworthy. */
export function shouldRepairWindowsCtrlAltChords(userAgent: string): boolean {
  // Only Chromium rewrites composing Ctrl+Alt to AltGraph; keep stock classification on Firefox paired clients to protect AltGr typing.
  return userAgent.includes('Windows') && userAgent.includes('Chrome/')
}

/** Only narrow Windows third-level-shift verdicts so genuine Ctrl+Alt reaches xterm encoders; preserve AltGr/macOS/non-Windows behavior. Missing private seams return false and retain historical chord drops. */
export function installWindowsCtrlAltChordRepair(
  terminal: Terminal,
  userAgent: string = navigator.userAgent
): boolean {
  if (!shouldRepairWindowsCtrlAltChords(userAgent)) {
    return false
  }
  const core = (terminal as unknown as TerminalWithThirdLevelShift)._core
  const stockClassification = core?._isThirdLevelShift
  if (!core || typeof stockClassification !== 'function') {
    console.warn(
      'xterm no longer exposes _core._isThirdLevelShift; Windows Ctrl+Alt chords will be dropped'
    )
    return false
  }
  const composedThirdLevelCodes = new Set<string>()
  core._isThirdLevelShift = function (browser, event) {
    const thirdLevel = stockClassification.call(this, browser, event)
    if (!thirdLevel || browser?.isWindows !== true) {
      if (event.type === 'keydown' && event.code) {
        composedThirdLevelCodes.delete(event.code)
      }
      return thirdLevel
    }
    const composed = !isGenuineWindowsCtrlAltChord(event)
    if (event.type === 'keydown' && event.code) {
      if (composed) {
        composedThirdLevelCodes.add(event.code)
      } else {
        composedThirdLevelCodes.delete(event.code)
      }
    }
    return composed
  }
  const stockKeyUp = core._keyUp
  if (typeof stockKeyUp === 'function') {
    core._keyUp = function (event) {
      // Skip Kitty release encoding for composed third-level keydowns while clearing pane/preview guards.
      if (event.code && composedThirdLevelCodes.delete(event.code)) {
        this._keyDownSeen = false
        this._customKeyEventHandler?.(event)
        this.updateCursorStyle?.(event)
        this._keyPressHandled = false
        return
      }
      stockKeyUp.call(this, event)
    }
  }
  const stockUpdateCursorStyle = core.updateCursorStyle
  if (typeof stockUpdateCursorStyle === 'function') {
    core.updateCursorStyle = function (event) {
      // Ctrl+Alt is never Alt+drag column selection, and Left Ctrl+Left Alt emulates AltGr on Windows.
      if (event.ctrlKey && event.altKey && !event.metaKey) {
        this.element?.classList.remove('column-select')
        return
      }
      stockUpdateCursorStyle.call(this, event)
    }
  }
  return true
}
