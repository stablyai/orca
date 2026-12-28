import {
  insertNativeChatPastedText,
  writeNativeChatComposerText,
  type NativeChatComposerInput
} from './native-chat-composer-input'
import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { withQuoteAppended } from '../../drafts/native-chat-selection-quote-draft'
import { dictationSeparators } from '../../../../../../shared/speech/dictation/dictation-transcript-spacing'

/** Insert/focus through the composer input for paste and imperative callers. */
export function useNativeChatTypedInsertion(args: {
  textareaRef: RefObject<NativeChatComposerInput | null>
  isComposing: () => boolean
  setDraft: (value: string) => void
  setCaret: Dispatch<SetStateAction<number>>
  setActiveSuggestion: Dispatch<SetStateAction<number>>
}): {
  insertTypedText: (text: string, options?: { dictated?: boolean }) => boolean
  readDraft: () => { text: string; cursor: number } | null
  writeDraft: (text: string, cursor: number) => boolean
  replaceText: (from: number, to: number, text: string) => void
  appendText: (text: string) => void
  acceptsText: () => boolean
  insertPastedText: (text: string) => boolean
  focus: (options?: { caretAtEnd?: boolean }) => boolean
  contains: (node: Node | null) => boolean
} {
  const { textareaRef, isComposing, setDraft, setCaret, setActiveSuggestion } = args

  const usableInput = useCallback((): NativeChatComposerInput | null => {
    const textarea = textareaRef.current
    return textarea && !textarea.disabled ? textarea : null
  }, [textareaRef])

  const showDraft = useCallback(
    (
      textarea: NativeChatComposerInput,
      next: string,
      nextCaret: number,
      revealCaret = false
    ): void => {
      // Mark the draft dirty before the suppressed transaction saves its chip document.
      setDraft(next)
      // An IME composition owns the field; the draft reaches it once the composition settles.
      if (!isComposing()) {
        writeNativeChatComposerText(textarea, next, nextCaret)
        if (revealCaret) {
          textarea.scrollCaretIntoView?.()
        }
      }
      setCaret(nextCaret)
      setActiveSuggestion(0)
    },
    [isComposing, setActiveSuggestion, setCaret, setDraft]
  )

  const insertTypedText = useCallback(
    (text: string, options?: { dictated?: boolean }): boolean => {
      const textarea = usableInput()
      if (!textarea) {
        return false
      }
      const { value } = textarea
      const selectionStart = textarea.selectionStart ?? value.length
      const selectionEnd = textarea.selectionEnd ?? selectionStart
      const before = value.slice(0, selectionStart)
      const after = value.slice(selectionEnd)
      const { leading, trailing } = options?.dictated
        ? dictationSeparators(before, text, after)
        : { leading: '', trailing: '' }
      showDraft(
        textarea,
        `${before}${leading}${text}${trailing}${after}`,
        before.length + leading.length + text.length
      )
      return true
    },
    [showDraft, usableInput]
  )

  const readDraft = useCallback(() => {
    const input = usableInput()
    return input && { text: input.value, cursor: input.selectionStart ?? input.value.length }
  }, [usableInput])

  const writeDraft = useCallback(
    (text: string, cursor: number): boolean => {
      const input = usableInput()
      if (!input || isComposing()) {
        return false
      }
      showDraft(input, text, cursor)
      return true
    },
    [isComposing, showDraft, usableInput]
  )

  const replaceText = useCallback(
    (from: number, to: number, text: string): void => {
      const textarea = usableInput()
      if (textarea) {
        const { value } = textarea
        showDraft(textarea, `${value.slice(0, from)}${text}${value.slice(to)}`, from + text.length)
      }
    },
    [showDraft, usableInput]
  )

  const appendText = useCallback(
    (text: string): void => {
      const textarea = usableInput()
      if (textarea) {
        // A quote the user adds lands after what they typed, as typing it would.
        const next = withQuoteAppended({ text: textarea.value }, text).text
        showDraft(textarea, next, next.length, true)
      }
    },
    [showDraft, usableInput]
  )

  const insertPastedText = useCallback(
    (text: string): boolean => insertNativeChatPastedText(textareaRef.current, text),
    [textareaRef]
  )

  const acceptsText = useCallback((): boolean => usableInput() !== null, [usableInput])

  const focus = useCallback(
    (options?: { caretAtEnd?: boolean }): boolean => {
      const textarea = usableInput()
      if (textarea && options?.caretAtEnd) {
        const end = textarea.value.length
        textarea.setSelectionRange(end, end)
        setCaret(end)
      }
      textarea?.focus()
      return textarea !== null
    },
    [setCaret, usableInput]
  )

  const contains = useCallback(
    (node: Node | null): boolean => textareaRef.current?.contains?.(node) === true,
    [textareaRef]
  )

  return {
    readDraft,
    writeDraft,
    insertTypedText,
    replaceText,
    appendText,
    acceptsText,
    insertPastedText,
    focus,
    contains
  }
}
