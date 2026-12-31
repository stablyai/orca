import {
  KITTY_REPORT_EVENT_TYPES,
  kittyReportsAllKeysAsEscapeCodes
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import {
  isTerminalHoverOrWheelReportOnly,
  isTerminalPointerReportOnly
} from '../../../../../../shared/terminal/input/terminal-untyped-input'

// Hangul jamo blocks plus precomposed syllables: text a Korean input method may later rebuild in place.
const HANGUL_TEXT = /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-힣ힰ-퟿ﾠ-ￜ]/u

type RetainedRange = {
  textarea: HTMLTextAreaElement
  start: number
  end: number
  text: string
}

/**
 * macOS 2-Set can commit a lone jamo as plain text and then rebuild it in place (ㅇ + ㅏ → 아) by
 * replacing that committed range (#9738). The jamo has already been sent, so keep it in the field for
 * the replacement to land, and erase it from the PTY when the input method replaces it.
 */
export type TerminalImeRetainedHangulCommit = {
  /** Returns true when the commit stays in the field instead of being cleared. */
  retain: (textarea: HTMLTextAreaElement, committedText: string) => boolean
  dispose: () => void
}

// Only these replacements are forwarded to the PTY afterwards; erasing for any other edit would lose text.
const FORWARDED_REPLACEMENT_INPUT_TYPES = new Set(['insertText', 'insertCompositionText'])
/* oxlint-disable no-control-regex -- terminal input is control sequences by definition */
const TYPED_OR_PASTED_TEXT = /^(?:[^\x1b]|\x1b\[200~)/
// Wheel in a full-screen app or an Alt-click; arrow keys are already dropped on keydown.
const CURSOR_KEYS = /^\x1b[[O][A-D]/
/* oxlint-enable no-control-regex */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Fn'])

function encodeBackspace(kittyKeyboardFlags: number): string {
  if (!kittyReportsAllKeysAsEscapeCodes(kittyKeyboardFlags)) {
    return '\x7f'
  }
  return (kittyKeyboardFlags & KITTY_REPORT_EVENT_TYPES) !== 0
    ? '\x1b[127u\x1b[127;1:3u'
    : '\x1b[127u'
}

function movesCursor(data: string): boolean {
  return (
    CURSOR_KEYS.test(data) ||
    (isTerminalPointerReportOnly(data) && !isTerminalHoverOrWheelReportOnly(data))
  )
}

function isIntact(range: RetainedRange): boolean {
  return range.textarea.value.slice(range.start, range.end) === range.text
}

function hangulRangeBeforeCaret(textarea: HTMLTextAreaElement, text: string): RetainedRange | null {
  if (!HANGUL_TEXT.test(text) || textarea.selectionStart !== textarea.selectionEnd) {
    return null
  }
  const end = textarea.selectionEnd
  const start = end - text.length
  const range = { textarea, start, end, text }
  return start >= 0 && isIntact(range) ? range : null
}

export function installTerminalImeRetainedHangulCommit(args: {
  terminalElement: HTMLElement
  sendInput: (data: string) => void
  getKittyKeyboardFlags: () => number
  /** macOS only. Without it, only commits the forwarder sends itself (via retain) can be erased. */
  subscribeToTerminalData?: (listener: (data: string) => void) => { dispose: () => void }
  getPendingCompositionText?: () => string
}): TerminalImeRetainedHangulCommit {
  let retained: RetainedRange | null = null
  // Why a candidate: a backspace for text the PTY has not received yet would erase earlier text.
  let candidate: RetainedRange | null = null

  // Consecutive commits extend one range so a rebuild spanning both still erases both.
  const extendRetained = (range: RetainedRange): void => {
    const previous =
      retained && retained.textarea === range.textarea && isIntact(retained) ? retained : null
    // The forwarder's own sends also pass through the terminal data listener, which records them first.
    if (previous && previous.end === range.end && previous.start <= range.start) {
      return
    }
    retained =
      previous && previous.end === range.start
        ? { ...range, start: previous.start, text: previous.text + range.text }
        : range
  }

  const retain = (textarea: HTMLTextAreaElement, committedText: string): boolean => {
    candidate = null
    const range = hangulRangeBeforeCaret(textarea, committedText)
    if (range) {
      extendRetained(range)
    } else {
      retained = null
    }
    return range !== null
  }

  // Runs ahead of the forwarder so it also sees the commits the forwarder swallows or leaves to xterm.
  const noteDeliveryCandidate = (event: Event): void => {
    if (event instanceof InputEvent && event.inputType === 'insertText' && event.data) {
      candidate =
        event.target instanceof HTMLTextAreaElement
          ? hangulRangeBeforeCaret(event.target, event.data)
          : null
    }
  }

  // Mirror the PTY edit or cursor move in the field so the input method stops rebuilding text it no longer owns.
  const dropFromField = (): void => {
    const range = retained
    retained = null
    if (range && isIntact(range) && range.end === range.textarea.value.length) {
      range.textarea.value = range.textarea.value.slice(0, range.start)
    }
  }

  const observeTerminalData = (data: string): void => {
    // A pending composition's own chunk can equal the candidate (ㅋㅋ), so until it settles both must be present.
    const pendingText = args.getPendingCompositionText?.() ?? ''
    if (candidate && data.endsWith(pendingText + candidate.text) && isIntact(candidate)) {
      extendRetained(candidate)
      candidate = null
    } else if (retained && TYPED_OR_PASTED_TEXT.test(data)) {
      retained = null
    } else if (retained && movesCursor(data)) {
      dropFromField()
    }
  }

  // Capture runs before xterm or the forwarder sends the replacement, so the PTY erases it first.
  const eraseReplacedRange = (event: Event): void => {
    // Text sent after this point may be the new composition's own, so it cannot confirm an older commit.
    if (event.type === 'compositionstart') {
      candidate = null
    }
    const range = retained
    if (!range || event.target !== range.textarea) {
      return
    }
    if (event instanceof InputEvent && !FORWARDED_REPLACEMENT_INPUT_TYPES.has(event.inputType)) {
      return
    }
    const { selectionStart, selectionEnd } = range.textarea
    const replacesRetainedTail =
      isIntact(range) &&
      selectionStart < selectionEnd &&
      selectionStart >= range.start &&
      // Backspace erases from the PTY cursor, so the replaced text must be the last text sent.
      selectionEnd === range.end &&
      selectionEnd === range.textarea.value.length
    // A composition owns the field from here; its clause selections must not read as rebuilds.
    if (replacesRetainedTail || event.type === 'compositionstart' || !isIntact(range)) {
      retained = null
    }
    if (!replacesRetainedTail) {
      return
    }
    const replaced = Array.from(range.textarea.value.slice(selectionStart, selectionEnd)).length
    args.sendInput(encodeBackspace(args.getKittyKeyboardFlags()).repeat(replaced))
  }

  // Chords and named keys (Backspace, Enter, Ctrl+C) edit the PTY without the input method's text; observed here because the pane handles some before the forwarder sees them.
  const dropOnNonTextKeydown = (event: KeyboardEvent): void => {
    const isPlainText = event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey
    if (isPlainText || event.keyCode === 229 || event.isComposing || MODIFIER_KEYS.has(event.key)) {
      return
    }
    candidate = null
    dropFromField()
  }

  // xterm empties the field on blur.
  const drop = (): void => {
    retained = null
    candidate = null
  }

  const terminalData = args.subscribeToTerminalData?.(observeTerminalData)
  if (terminalData) {
    args.terminalElement.addEventListener('input', noteDeliveryCandidate, true)
  }
  args.terminalElement.addEventListener('compositionstart', eraseReplacedRange, true)
  args.terminalElement.addEventListener('beforeinput', eraseReplacedRange, true)
  args.terminalElement.addEventListener('keydown', dropOnNonTextKeydown, true)
  args.terminalElement.addEventListener('blur', drop, true)

  return {
    retain,
    dispose: () => {
      retained = null
      candidate = null
      terminalData?.dispose()
      args.terminalElement.removeEventListener('input', noteDeliveryCandidate, true)
      args.terminalElement.removeEventListener('keydown', dropOnNonTextKeydown, true)
      args.terminalElement.removeEventListener('blur', drop, true)
      args.terminalElement.removeEventListener('compositionstart', eraseReplacedRange, true)
      args.terminalElement.removeEventListener('beforeinput', eraseReplacedRange, true)
    }
  }
}
