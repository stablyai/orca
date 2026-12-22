import { useLayoutEffect, useRef, type RefObject } from 'react'
import { dictationSeparators } from '../../../../../shared/speech/dictation/dictation-transcript-spacing'
import { registerDictationComposerTarget } from '../../dictation/dictation-insertion-target'
import { useNativeChatDictation } from '../../native-chat/composer/editor/use-native-chat-dictation'

type TextSelection = { start: number; end: number; text: string }

/** Dictation button state and target registration for the Needs-you "Other…" inline textarea. */
export function useBotItemOtherDictation({
  rowRef,
  fieldRef,
  value,
  onChange,
  active
}: {
  rowRef: RefObject<HTMLDivElement | null>
  fieldRef: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (next: string, caret: number) => void
  active: boolean
}) {
  const valueRef = useRef(value)
  const onChangeRef = useRef(onChange)
  const selectionRef = useRef<TextSelection | null>(null)
  const pendingCaretRef = useRef<{ caret: number; text: string } | null>(null)
  useLayoutEffect(() => {
    valueRef.current = value
    onChangeRef.current = onChange
  })
  useLayoutEffect(() => {
    const pending = pendingCaretRef.current
    pendingCaretRef.current = null
    if (!pending || pending.text !== value) {
      return
    }
    const input = fieldRef.current
    if (input && input.ownerDocument.activeElement === input) {
      input.setSelectionRange(pending.caret, pending.caret)
    }
  }, [fieldRef, value])
  const dictation = useNativeChatDictation(fieldRef, false)

  useLayoutEffect(() => {
    const element = rowRef.current
    if (!active || !element) {
      return
    }
    return registerDictationComposerTarget(element, (raw) => {
      if (!element.isConnected || element.closest('fieldset')?.disabled) {
        return false
      }
      const text = raw.replace(/[\r\n\u2028\u2029]/g, ' ')
      const current = valueRef.current
      const input = fieldRef.current
      const hasDomSelection =
        input !== null &&
        input.value === current &&
        input.selectionStart !== null &&
        input.selectionEnd !== null
      const focused = input !== null && input.ownerDocument.activeElement === input
      // When blurred, a controlled value update resets DOM selection to the end, so prefer selectionRef.
      const placed =
        focused && hasDomSelection
          ? { start: input.selectionStart, end: input.selectionEnd }
          : selectionRef.current?.text === current
            ? selectionRef.current
            : hasDomSelection
              ? { start: input.selectionStart, end: input.selectionEnd }
              : null
      const start = Math.min(placed?.start ?? current.length, current.length)
      const end = Math.max(start, Math.min(placed?.end ?? current.length, current.length))
      const before = current.slice(0, start)
      const after = current.slice(end)
      const { leading, trailing } = dictationSeparators(before, text, after)
      const next = `${before}${leading}${text}${trailing}${after}`
      const caret = start + leading.length + text.length
      valueRef.current = next
      selectionRef.current = { start: caret, end: caret, text: next }
      pendingCaretRef.current = { caret, text: next }
      onChangeRef.current(next, caret)
      return true
    })
  }, [active, fieldRef, rowRef])

  return {
    dictation,
    showButton: !dictation.dictationDisabled || dictation.isDictating,
    recordSelection: (input: HTMLTextAreaElement, text?: string) => {
      selectionRef.current = {
        start: input.selectionStart,
        end: input.selectionEnd,
        text: text ?? input.value
      }
    }
  }
}
