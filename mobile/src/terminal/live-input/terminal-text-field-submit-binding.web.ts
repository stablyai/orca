import type { TextInputInstance } from 'react-native'
import { hostOs } from '../../platform/host-os'
import { isAndroidUserAgent } from '../../platform/text-input/live-input-composing-range'
import { createTerminalKeyChordInput } from '../key-input/terminal-key-chord-input'
import { getTerminalLiveSpecialKeyId } from './terminal-live-input'
import type { TerminalLiveAccessoryInput } from './terminal-live-accessory-input'

import type { TerminalTextFieldSubmitBindingOptions } from './terminal-text-field-submit-binding'

// Plain caret keys reach onKeyPress, which keeps them in the field while it holds text.
const FIELD_CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End'])

/** An input method, the browser or the system takes it first. */
function keyBelongsElsewhere(event: KeyboardEvent, os: ReturnType<typeof hostOs>): boolean {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    event.getModifierState('AltGraph') ||
    (event.ctrlKey && event.altKey) ||
    (os === 'ios' && event.altKey && event.key.length === 1) ||
    (event.ctrlKey && event.key === ' ')
  )
}

function fieldTakesKey(event: KeyboardEvent, isSpecialKey: boolean): boolean {
  const { key, ctrlKey, altKey, shiftKey } = event
  if (key === 'Enter') {
    // Only Shift+Enter and Ctrl+Enter are captured as chords; other Enters submit the field.
    return altKey || shiftKey === ctrlKey
  }
  if (key === 'Backspace' || key === 'Delete') {
    return true
  }
  if (FIELD_CARET_KEYS.has(key) && !ctrlKey && !altKey && !shiftKey) {
    return true
  }
  return !isSpecialKey && !(key.length === 1 && (ctrlKey || altKey))
}

// RN Web skips composing Enter keydowns; beforeinput line breaks recover those submits.
// Submitted keydowns are cancelled, preventing duplicates; candidate acceptance emits insertCompositionText and remains untouched.
// A commit's last input event still reports composing and none follows compositionend, so report the commit here.
export function bindTerminalTextFieldSubmit(
  node: TextInputInstance | null,
  onSubmit: () => void,
  onKeyChord?: (input: TerminalLiveAccessoryInput) => boolean,
  onCompositionEnd?: (text: string) => void,
  options?: TerminalTextFieldSubmitBindingOptions
): () => void {
  if (!(node instanceof HTMLInputElement) && !(node instanceof HTMLTextAreaElement)) {
    return () => {}
  }
  const field = node
  const submitOnLineBreak = (event: Event): void => {
    if (!(event instanceof InputEvent)) {
      return
    }
    if (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph') {
      return
    }
    event.preventDefault()
    onSubmit()
  }
  const os = hostOs()
  const captureHardwareChords = os === 'android' || os === 'ios'
  let composing = false
  // Only repair Android's collapsed caret-at-0 reset on a non-empty hidden field; leaves iOS
  // trackpad/Cmd+A and paired-bracket caret placement (e.g. （|）) untouched.
  const pinCaretFromZeroToEnd = (): void => {
    if (
      !isAndroidUserAgent() ||
      !options?.keepCaretAtEnd?.() ||
      composing ||
      document.activeElement !== field
    ) {
      return
    }
    const end = field.value.length
    if (end > 0 && field.selectionStart === 0 && field.selectionEnd === 0) {
      try {
        field.setSelectionRange(end, end)
      } catch {}
    }
  }
  const startComposition = (): void => {
    composing = true
  }
  const endComposition = (): void => {
    composing = false
    onCompositionEnd?.(field.value)
    pinCaretFromZeroToEnd()
    queueMicrotask(pinCaretFromZeroToEnd)
  }
  const handleBlur = (): void => {
    composing = false
  }
  // A script clear mid-composition emits no compositionend; clear stale composing on non-composing input.
  const syncComposingOnInput = (event: Event): void => {
    if (event instanceof InputEvent && !event.isComposing) {
      composing = false
    }
  }
  const captureKeyChord = (event: Event): void => {
    if (!(event instanceof KeyboardEvent)) {
      return
    }
    if (!captureHardwareChords || !onKeyChord || composing || keyBelongsElsewhere(event, os)) {
      return
    }
    const specialKey = event.key === 'Enter' ? 'enter' : getTerminalLiveSpecialKeyId(event.key)
    if (fieldTakesKey(event, Boolean(specialKey))) {
      return
    }
    const input = createTerminalKeyChordInput({
      key: specialKey ?? event.key,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey
    })
    if (!input || !onKeyChord(input)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  field.addEventListener('beforeinput', submitOnLineBreak)
  field.addEventListener('compositionstart', startComposition)
  field.addEventListener('compositionend', endComposition)
  field.addEventListener('blur', handleBlur)
  field.addEventListener('focus', pinCaretFromZeroToEnd)
  field.addEventListener('input', syncComposingOnInput)
  field.addEventListener('keydown', captureKeyChord, true)
  document.addEventListener('selectionchange', pinCaretFromZeroToEnd)
  return () => {
    field.removeEventListener('beforeinput', submitOnLineBreak)
    field.removeEventListener('compositionstart', startComposition)
    field.removeEventListener('compositionend', endComposition)
    field.removeEventListener('blur', handleBlur)
    field.removeEventListener('focus', pinCaretFromZeroToEnd)
    field.removeEventListener('input', syncComposingOnInput)
    field.removeEventListener('keydown', captureKeyChord, true)
    document.removeEventListener('selectionchange', pinCaretFromZeroToEnd)
  }
}
