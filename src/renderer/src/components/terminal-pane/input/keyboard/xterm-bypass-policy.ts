import { keybindingMatchesInput } from '../../../../../../shared/keybindings/matching'
import { kittyReportsAllKeysAsEscapeCodes } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { isHangulJamoKeyText } from '../ime/hangul-jamo-key'
import { getLayoutBaseCharacterForCode } from '../../../../lib/keyboard-layout/layout-base-character'
import { isTerminalImeCandidateSelectionKeyEvent } from '../ime/terminal-ime-candidate-key-release-guard'

/** Bypass Kitty encoding before it cancels clipboard/native-menu keydowns; cancellation suppresses Chromium’s copy event and OS bindings. */

export type XtermBypassEvent = {
  type: string
  key: string
  code?: string
  keyCode?: number
  isComposing?: boolean
  repeat?: boolean
  defaultPrevented?: boolean
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export type XtermBypassOptions = {
  isMac: boolean
  kittyKeyboardFlags?: number
  /** On Windows/Linux, Ctrl+C copies only with a selection; otherwise it must reach SIGINT. */
  hasSelection: boolean
  /** iOS/iPadOS WebKit may compose CJK through field rewrites without a composition session; see terminal-ios-hangul-preedit.ts. */
  isIosWeb?: boolean
}

export type XtermImeKeyboardOptions = {
  compositionActive: boolean
  /** Candidate keys remain IME-owned during composition and a short post-compositionend window. */
  candidateKeyGuardActive: boolean
  /** True when the pending-release guard already matched this specific event. */
  pendingCandidateKeyReleaseActive: boolean
  // Require explicit macOS policy so fallback 229 suppression cannot swallow the first key after an input-source switch.
  isMac: boolean
  // Keep Windows preedit-diff suppression separate from macOS/Linux standalone 229 commits.
  isLinux: boolean
  // Android soft keyboards send letters and Backspace as bare 229 keydowns that xterm must see to commit (#50460).
  isAndroid: boolean
}

export const TERMINAL_INTERRUPT_INPUT = '\x03'
const TERMINAL_MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'])
const TERMINAL_IME_OWNED_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'Backspace',
  'Delete',
  'End',
  'Enter',
  'Escape',
  'Home',
  'PageDown',
  'PageUp'
])

function isSingleNonAsciiPrintableText(key: string): boolean {
  const chars = Array.from(key)
  if (chars.length !== 1) {
    return false
  }
  const codePoint = chars[0].codePointAt(0)
  return codePoint !== undefined && codePoint >= 0x80
}

function isXtermHandledKeyEvent(type: string): boolean {
  return type === 'keydown' || type === 'keyup'
}

// iOS field edits need native printable-key defaults; bypass keypress too so xterm cannot duplicate the preedit commit.
export function shouldBypassXtermForIosTextEdit(
  event: XtermBypassEvent,
  isIosWeb: boolean
): boolean {
  if (!isIosWeb || event.ctrlKey || event.metaKey || event.altKey) {
    return false
  }
  if (event.isComposing === true) {
    // Real composition sessions stay with xterm’s CompositionHelper.
    return false
  }
  if (!isXtermHandledKeyEvent(event.type) && event.type !== 'keypress') {
    return false
  }
  // Only jamo has a downstream preedit sender; claiming Cyrillic/kana would swallow every path to the PTY.
  return isHangulJamoKeyText(event.key)
}

export function shouldSuppressTerminalImeKeyboardEvent(
  event: XtermBypassEvent,
  options: XtermImeKeyboardOptions
): boolean {
  const {
    compositionActive,
    candidateKeyGuardActive,
    pendingCandidateKeyReleaseActive,
    isMac,
    isLinux,
    isAndroid
  } = options
  const suppressCandidateKey =
    isLinux &&
    (pendingCandidateKeyReleaseActive ||
      (candidateKeyGuardActive && isTerminalImeCandidateSelectionKeyEvent(event)))
  if (event.type === 'keypress') {
    // A bypassed keydown still fires native keypress; suppress IME-owned selectors there too.
    return suppressCandidateKey
  }
  if (!isXtermHandledKeyEvent(event.type)) {
    return false
  }
  // Suppress composing/Process keys, but let bare macOS/Linux/Android 229 schedule commit diffs; Windows retains suppression for its preedit race.
  const passesStandalone229Keydown = isMac || isLinux || isAndroid
  const passesIdleComposing229Keydown =
    event.type === 'keydown' &&
    event.keyCode === 229 &&
    event.isComposing === true &&
    !compositionActive &&
    passesStandalone229Keydown
  return (
    (event.isComposing === true && !passesIdleComposing229Keydown) ||
    (event.keyCode === 229 &&
      (event.type !== 'keydown' || compositionActive || !passesStandalone229Keydown)) ||
    (compositionActive && TERMINAL_IME_OWNED_KEYS.has(event.key)) ||
    suppressCandidateKey
  )
}

export function shouldPreventDefaultTerminalImeCandidateKey(
  event: XtermBypassEvent,
  options: XtermImeKeyboardOptions
): boolean {
  // Bypass alone leaves native defaults; prevent candidate keypress/textarea edits from leaking through a later 229 diff.
  return (
    event.type === 'keydown' &&
    options.isLinux &&
    options.candidateKeyGuardActive &&
    isTerminalImeCandidateSelectionKeyEvent(event)
  )
}

/**
 * A logical key a Latin layout could have produced. Only then is `key` authoritative:
 * Dvorak moving `c` elsewhere is a real remap and must be honoured.
 */
function isLatinLetterKey(normalizedKey: string): boolean {
  return normalizedKey.length === 1 && normalizedKey >= 'a' && normalizedKey <= 'z'
}

function isTerminalInterruptCKey(event: XtermBypassEvent): boolean {
  const normalizedKey = event.key.toLowerCase()
  if (isLatinLetterKey(normalizedKey)) {
    return normalizedKey === 'c'
  }
  // For non-Latin IME glyphs, consult the Latin base layout so remapped physical KeyC does not become a false interrupt.
  const layoutBaseKey = event.code
    ? getLayoutBaseCharacterForCode(event.code)?.toLowerCase()
    : undefined
  if (layoutBaseKey !== undefined && isLatinLetterKey(layoutBaseKey)) {
    return layoutBaseKey === 'c'
  }
  // True non-Latin maps cannot name logical C; use terminal physical-position fallback, also for empty/Unidentified keys.
  return event.code === 'KeyC' || event.keyCode === 67
}

export function isPlainCtrlC(event: XtermBypassEvent): boolean {
  return (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    isTerminalInterruptCKey(event)
  )
}

function matchesClipboardBinding(
  binding: string,
  event: XtermBypassEvent,
  platform: NodeJS.Platform
): boolean {
  return keybindingMatchesInput(binding, event, platform)
}

/**
 * Unselected dedicated copy chords belong to an app that negotiated Kitty keyboard
 * reporting: apps like Claude Code and Codex capture the mouse, so their highlight is
 * never an xterm selection. Without negotiation, unselected copy chords still send nothing.
 */
export function isAppOwnedCopyChord(
  event: XtermBypassEvent,
  options: Pick<XtermBypassOptions, 'isMac' | 'hasSelection' | 'kittyKeyboardFlags'>
): boolean {
  if (options.hasSelection || (options.kittyKeyboardFlags ?? 0) === 0) {
    return false
  }
  return options.isMac
    ? matchesClipboardBinding('Mod+C', event, 'darwin')
    : matchesClipboardBinding('Ctrl+Shift+C', event, 'linux')
}

export function shouldHandleTerminalInterruptKeyboardEvent(
  event: XtermBypassEvent,
  options: XtermBypassOptions
): boolean {
  if (!isXtermHandledKeyEvent(event.type) || !isPlainCtrlC(event)) {
    return false
  }

  if (options.isMac) {
    return true
  }

  return !options.hasSelection
}

export function shouldSuppressTerminalInterruptKeyup(event: XtermBypassEvent): boolean {
  return (
    event.type === 'keyup' &&
    isTerminalInterruptCKey(event) &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  )
}

export function shouldSuppressTerminalModifierKeyboardEvent(event: XtermBypassEvent): boolean {
  return isXtermHandledKeyEvent(event.type) && TERMINAL_MODIFIER_KEYS.has(event.key)
}

// Key equivalents of the native macOS menu items (src/main/menu/); no page handler claims them.
const MAC_NATIVE_MENU_CHORDS = [
  'Mod+H',
  'Mod+Alt+H',
  'Mod+M',
  'Mod+Q',
  'Mod+Ctrl+F',
  'Mod+Alt+I',
  'Ctrl+Home',
  'Ctrl+End'
]

/** Kitty encoding would cancel these keydowns, so the menu never sees them (#20837). */
export function isMacNativeMenuChord(event: XtermBypassEvent): boolean {
  return MAC_NATIVE_MENU_CHORDS.some((binding) => keybindingMatchesInput(binding, event, 'darwin'))
}

/** xterm reports every keypad key as CSI-u, but the kitty protocol sends a key that types text as that text: leave it to the keypress (#49533). */
export function isKittyNumpadTextKeydown(
  event: XtermBypassEvent,
  kittyKeyboardFlags: number
): boolean {
  return (
    event.type === 'keydown' &&
    kittyKeyboardFlags !== 0 &&
    !kittyReportsAllKeysAsEscapeCodes(kittyKeyboardFlags) &&
    event.code?.startsWith('Numpad') === true &&
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    // Composing and 229 keydowns belong to xterm's composition helper.
    event.isComposing !== true &&
    event.keyCode !== 229
  )
}

type XtermKeyboardBypassOptions = XtermBypassOptions & {
  /** Whether terminal.paste is bound to this chord; called only for Windows/Linux native paste chords. */
  matchesPasteBinding: (event: XtermBypassEvent) => boolean
}

/** Bypass xterm encoding for native clipboard/menu handling or layout-aware text events. */
export function shouldBypassXtermKeyboardEvent(
  event: XtermBypassEvent,
  options: XtermKeyboardBypassOptions
): boolean {
  if (shouldBypassXtermForIosTextEdit(event, options.isIosWeb === true)) {
    return true
  }
  if (!isXtermHandledKeyEvent(event.type)) {
    return false
  }

  const { isMac, hasSelection } = options
  const platformModifierHeld = isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey

  if (event.defaultPrevented && platformModifierHeld) {
    // Already-handled app shortcuts must not also reach the shell when propagation continues.
    return true
  }

  if (
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    isSingleNonAsciiPrintableText(event.key)
  ) {
    // Kitty derives Latin shifted codes from physical keys; use Chromium layout text and suppress release CSI-u too.
    return true
  }

  if (isAppOwnedCopyChord(event, options)) {
    return false
  }

  if (isMac) {
    // Orca's own Cmd chords are claimed earlier; web paste still needs Chromium’s native event.
    return (
      matchesClipboardBinding('Mod+C', event, 'darwin') ||
      matchesClipboardBinding('Mod+V', event, 'darwin') ||
      (!options.isIosWeb && isMacNativeMenuChord(event))
    )
  }

  // Windows/Linux: copy chords bubble, Ctrl+C only with a selection (otherwise it's SIGINT).
  // Native paste chords bubble only while bound to terminal.paste; unbound ones go to xterm,
  // which in legacy mode encodes only Ctrl+V (Ctrl+Shift+V and Shift+Insert need Kitty mode).
  if (matchesClipboardBinding('Ctrl+Shift+C', event, 'linux')) {
    return true
  }
  if (matchesClipboardBinding('Ctrl+C', event, 'linux') && hasSelection) {
    return true
  }
  if (
    matchesClipboardBinding('Ctrl+V', event, 'linux') ||
    matchesClipboardBinding('Ctrl+Shift+V', event, 'linux') ||
    matchesClipboardBinding('Shift+Insert', event, 'linux')
  ) {
    return options.matchesPasteBinding(event)
  }
  return false
}
