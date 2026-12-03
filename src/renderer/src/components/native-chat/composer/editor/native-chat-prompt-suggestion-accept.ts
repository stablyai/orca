import type { KeyboardEvent } from 'react'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** Puts the shown suggestion in the empty draft, as typing it would; nothing is sent. */
export function insertNativeChatPromptSuggestion(
  suggestion: string | undefined,
  input: NativeChatComposerInput | null
): boolean {
  if (!suggestion || !input?.insertText || input.disabled || input.value !== '') {
    return false
  }
  input.focus()
  input.insertText(suggestion)
  return true
}

/** Tab or Right Arrow accepts the shown suggestion. */
export function acceptNativeChatPromptSuggestion(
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
    isComposing() ||
    !insertNativeChatPromptSuggestion(suggestion, input)
  ) {
    return false
  }
  event.preventDefault()
  return true
}
