import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { replaceTextareaText } from '@/lib/text-input/replace-textarea-text'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { appendNativeChatQuote } from '#shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  hiddenCharacterRemovalNotice,
  stripHiddenPromptCharacters
} from '#shared/text/prompt-hidden-characters'
import { isUtf8ByteLengthWithinLimit } from '#shared/text/utf8-byte-limits'
import type { NativeChatQuoteTarget } from './NativeChatSelectionQuote'

/** Marks a card's answer field that takes quotes while the card replaces the message box. */
export const NATIVE_CHAT_QUOTE_TARGET_PROPS = { 'data-native-chat-quote-target': '' } as const

/** The box open for the reader's answer in `root`: its message box, or the card's field that replaced it. */
export function openQuoteTarget(
  root: Element | null,
  composer: NativeChatQuoteTarget | null
): Pick<NativeChatQuoteTarget, 'appendText'> | null {
  if (composer?.acceptsText()) {
    return composer
  }
  const field = Array.from(
    root?.querySelectorAll<HTMLTextAreaElement>(
      'textarea[data-native-chat-quote-target]:not(:disabled)'
    ) ?? []
  ).find((candidate) => !candidate.closest('[hidden], [inert]'))
  return field ? { appendText: (quote) => appendQuoteToField(field, quote) } : null
}

function appendQuoteToField(field: HTMLTextAreaElement, quote: string): void {
  const { text, removed } = stripHiddenPromptCharacters(quote)
  const next = appendNativeChatQuote(field.value, text)
  // The browser would cut an edit past maxLength without a word, and the host refuses an answer past these bytes.
  if (
    (field.maxLength >= 0 && next.length > field.maxLength) ||
    !isUtf8ByteLengthWithinLimit(next, AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES)
  ) {
    toast.error(
      translate('components.native-chat.quoteTooLong', 'This quote is too long for the reply.')
    )
    return
  }
  if (removed) {
    toast(hiddenCharacterRemovalNotice(removed, translate))
  }
  replaceTextareaText(field, next, field.value.trimEnd().length, field.value.length)
  // Firefox ignores that edit and WebKit drops its last line break; written this way, Undo is lost.
  if (field.value !== next) {
    field.setRangeText(next, 0, field.value.length)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  // The edit leaves the caret a line early, and the quote out of view in the field or its card.
  focusAtEnd(field)
  field.scrollTop = field.scrollHeight
  field.scrollIntoView({ block: 'end' })
}
