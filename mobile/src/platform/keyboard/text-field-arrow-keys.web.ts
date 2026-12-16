import { hostOs } from '../host-os.web'

type TextField = HTMLInputElement | HTMLTextAreaElement

const BACKWARD_KEYS = new Set(['ArrowLeft', 'ArrowUp'])
const FORWARD_KEYS = new Set(['ArrowRight', 'ArrowDown'])
const RTL_SCRIPTS = String.raw`\p{sc=Arabic}\p{sc=Hebrew}\p{sc=Syriac}\p{sc=Thaana}\p{sc=Nko}\p{sc=Adlam}`
const RTL_LETTER = new RegExp(`[${RTL_SCRIPTS}]`, 'u')
const LTR_LETTER_OR_DIGIT = new RegExp(String.raw`\p{N}|(?![${RTL_SCRIPTS}])\p{L}`, 'u')
// The script checks cost up to ~25 ns per char, so a longer edge line is left to the browser.
const MAX_CHECKED_LINE_LENGTH = 10_000

function isInputOrTextarea(target: EventTarget | null): target is TextField {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
}

// Searches only the MAX_CHECKED_LINE_LENGTH + 1 chars next to the edge, so a huge single-line value costs no more.
function edgeLine(value: string, atStart: boolean): string | null {
  const nearEdge = atStart
    ? value.slice(0, MAX_CHECKED_LINE_LENGTH + 1)
    : value.slice(-(MAX_CHECKED_LINE_LENGTH + 1))
  const newline = atStart ? nearEdge.indexOf('\n') : nearEdge.lastIndexOf('\n')
  if (newline === -1) {
    return nearEdge.length > MAX_CHECKED_LINE_LENGTH ? null : nearEdge
  }
  return atStart ? nearEdge.slice(0, newline) : nearEdge.slice(newline + 1)
}

// Left/Right move the caret visually, so offset 0 or the end is a visual edge only in a line of one direction; in a
// mixed line (or one with digits next to RTL letters) the edge character can sit mid-line. RN Web gives every field
// dir=auto, so a one-direction line runs in its own direction. Returns null when that cannot be told.
function edgeLineIsRtl(value: string, atStart: boolean): boolean | null {
  const line = edgeLine(value, atStart)
  if (line === null) {
    return null
  }
  const rtl = RTL_LETTER.test(line)
  return rtl && LTR_LETTER_OR_DIGIT.test(line) ? null : rtl
}

function caretCannotMove(field: TextField, key: string): boolean {
  const { selectionStart, selectionEnd, value } = field
  if (
    selectionStart === null ||
    selectionStart !== selectionEnd ||
    (selectionStart !== 0 && selectionStart !== value.length)
  ) {
    return false
  }
  const rtl =
    key === 'ArrowLeft' || key === 'ArrowRight' ? edgeLineIsRtl(value, selectionStart === 0) : false
  if (rtl === null) {
    return false
  }
  // In right-to-left text the left arrow moves toward the end.
  const backward = BACKWARD_KEYS.has(key) !== rtl
  return backward ? selectionStart === 0 : selectionStart === value.length
}

function keepArrowInField(event: Event): void {
  const field = event.currentTarget
  if (
    !(event instanceof KeyboardEvent) ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !(BACKWARD_KEYS.has(event.key) || FORWARD_KEYS.has(event.key)) ||
    !isInputOrTextarea(field)
  ) {
    return
  }
  if (caretCannotMove(field, event.key)) {
    event.preventDefault()
  }
}

// Android WebView turns on spatial navigation on arrow (D-pad) keys, so an arrow the caret cannot take moves focus
// to the nearest button and closes the keyboard; keyboards send these arrows to slide the cursor (#52357).
export function startKeepingArrowKeysInTextFields(): void {
  if (hostOs() !== 'android') {
    return
  }
  // On the field itself: RN Web's TextInput stops keydown from bubbling to the document, and the field's own
  // capturing handlers (the terminal's arrow keys) must still see the key before it is cancelled. Adding the
  // same listener again on a later focus is a no-op.
  document.addEventListener(
    'focusin',
    (event) => {
      if (isInputOrTextarea(event.target)) {
        event.target.addEventListener('keydown', keepArrowInField)
      }
    },
    { capture: true }
  )
}
