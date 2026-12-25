import type { KeyboardEvent, RefObject } from 'react'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { takeNativeChatKeptSuggestion } from '../suggestions/native-chat-kept-suggestions'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** Puts the shown suggestion in the empty draft, as typing it would; nothing is sent. */
export function insertNativeChatPromptSuggestion(
  suggestion: string | undefined,
  input: NativeChatComposerInput | null,
  isComposing?: () => boolean
): boolean {
  if (
    !suggestion ||
    !input?.insertText ||
    input.disabled ||
    input.value !== '' ||
    isComposing?.()
  ) {
    return false
  }
  input.focus()
  input.insertText(suggestion)
  return true
}

/** Tab or Right Arrow accepts the shown suggestion. */
function acceptNativeChatPromptSuggestion(
  event: KeyboardEvent<HTMLElement>,
  suggestion: string | undefined,
  input: NativeChatComposerInput | null,
  isComposing: () => boolean
): boolean {
  const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
  if (
    !plain ||
    (event.key !== 'Tab' && event.key !== 'ArrowRight') ||
    isImeOwnedKeyboardEvent(event) ||
    !insertNativeChatPromptSuggestion(suggestion, input, isComposing)
  ) {
    return false
  }
  event.preventDefault()
  return true
}

/** The box's own suggestion, taken by key or press; once in the draft it leaves the kept ones. */
export function useNativeChatPromptSuggestionAccept(
  scopeKey: string,
  suggestion: string | undefined,
  inputRef: RefObject<NativeChatComposerInput | null>,
  isComposing: () => boolean
): { press: () => void; key: (event: KeyboardEvent<HTMLElement>) => boolean } {
  const settle = (accepted: boolean): boolean => {
    if (accepted && suggestion) {
      takeNativeChatKeptSuggestion(scopeKey, suggestion)
    }
    return accepted
  }
  return {
    press: useLatestHandler(() => {
      settle(insertNativeChatPromptSuggestion(suggestion, inputRef.current, isComposing))
    }),
    key: (event) =>
      settle(acceptNativeChatPromptSuggestion(event, suggestion, inputRef.current, isComposing))
  }
}

/** Puts a kept suggestion in the draft, on its own line after anything already written. */
export function appendNativeChatPromptSuggestion(
  suggestion: string,
  input: NativeChatComposerInput | null,
  isComposing: () => boolean
): boolean {
  if (!input?.insertText || input.disabled || isComposing()) {
    return false
  }
  const { value } = input
  input.focus()
  input.setSelectionRange(value.length, value.length)
  input.insertText(value === '' || value.endsWith('\n') ? suggestion : `\n${suggestion}`)
  return true
}
