import { useLayoutEffect, useRef, type RefObject } from 'react'
import { dictationSeparators } from '../../../../../../shared/speech/dictation/dictation-transcript-spacing'
import { registerDictationComposerTarget } from '../../../dictation/dictation-insertion-target'
import { useNativeChatDictation } from '../../../native-chat/composer/editor/use-native-chat-dictation'

type TextSelection = { start: number; end: number; text: string }

const joinLines = (text: string): string => text.replace(/[\r\n\u2028\u2029]/g, ' ')

/** Dictation button state and target registration for a question's inline textarea. */
export function useBotItemOtherDictation({
  rowRef,
  fieldRef,
  value,
  onChange,
  active,
  answerCard,
  step,
  onStart,
  clean = joinLines
}: {
  rowRef: RefObject<HTMLDivElement | null>
  fieldRef: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (next: string) => void
  active: boolean
  /** Selects the card around the row, which then takes the words for its open question only. */
  answerCard?: string
  /** The question shown, when one row serves several. */
  step?: number
  /** Dictation into this field was asked for, by its mic or the shortcut. */
  onStart?: () => void
  clean?: (transcript: string) => string
}) {
  const valueRef = useRef(value)
  const onChangeRef = useRef(onChange)
  const cleanRef = useRef(clean)
  const onStartRef = useRef(onStart)
  const selectionRef = useRef<TextSelection | null>(null)
  const pendingCaretRef = useRef<{ caret: number; text: string } | null>(null)
  useLayoutEffect(() => {
    valueRef.current = value
    onChangeRef.current = onChange
    cleanRef.current = clean
    onStartRef.current = onStart
  })
  useLayoutEffect(() => {
    selectionRef.current = null
    pendingCaretRef.current = null
  }, [step])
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
  const startRef = useRef({
    focus: () => {
      onStartRef.current?.()
      rowRef.current?.querySelector('textarea')?.focus()
    }
  })
  const dictation = useNativeChatDictation(startRef, false)

  useLayoutEffect(() => {
    const row = rowRef.current
    const element = answerCard ? row?.closest<HTMLElement>(answerCard) : row
    if (!active || !row || !element) {
      return
    }
    const insert = (raw: string): boolean => {
      if (!element.isConnected || element.closest('fieldset')?.disabled) {
        return false
      }
      const text = cleanRef.current(raw)
      if (!text) {
        return true
      }
      const current = valueRef.current
      const input = row.querySelector('textarea')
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
      onChangeRef.current(next)
      // Unchanged text re-runs no caret effect, and later words would replace what is still selected.
      if (focused && next === current) {
        input.setSelectionRange(caret, caret)
      }
      return true
    }
    return registerDictationComposerTarget(
      element,
      insert,
      undefined,
      answerCard ? startRef.current.focus : undefined
    )
  }, [active, answerCard, rowRef])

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
