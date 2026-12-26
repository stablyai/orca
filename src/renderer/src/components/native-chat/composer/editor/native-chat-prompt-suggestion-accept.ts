import type { KeyboardEvent } from 'react'
import type { NativeChatComposerInput } from './native-chat-composer-input'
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
    !insertNativeChatPromptSuggestion(suggestion, input, isComposing)
  ) {
    return false
  }
  event.preventDefault()
  return true
}

export type PromptSuggestionPreview = { scope: string; id: string; draft: string }

export function currentPromptSuggestionPreview(
  preview: PromptSuggestionPreview | null,
  scope: string,
  draft: string,
  suggestion: { id: string; text: string } | null | undefined
): string | undefined {
  return preview &&
    preview.scope === scope &&
    preview.draft === draft &&
    preview.id === suggestion?.id
    ? suggestion.text
    : undefined
}

export function promptSuggestionPreviewKey(
  event: globalThis.KeyboardEvent,
  visible: boolean,
  isComposing: () => boolean
): boolean {
  if (event.defaultPrevented || event.shiftKey || event.altKey || event.metaKey) {
    return false
  }
  const matches = event.ctrlKey
    ? event.key === ' ' || (event.key === 'Unidentified' && event.code === 'Space')
    : visible && event.key === 'Escape'
  return matches && !isImeOwnedKeyboardEvent(event) && !isComposing()
}
