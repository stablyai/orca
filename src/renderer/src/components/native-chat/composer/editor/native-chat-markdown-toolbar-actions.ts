import type { RefObject } from 'react'
import { markdownKeyEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { markdownTextEdit } from './native-chat-markdown-edit-changes'
import {
  markdownFormatEdit,
  type MarkdownFormatCommand,
  type MarkdownFormatEdit
} from './native-chat-markdown-format'

/** Writes the edit `plan` makes for the composer's text, as one undo step, and moves the selection. */
export function applyMarkdownPlan(
  input: NativeChatComposerInput | null,
  plan: (text: string, start: number, end: number) => MarkdownFormatEdit
): void {
  if (!input || input.disabled || !input.applyTextEdit) {
    return
  }
  const { value, selectionStart, selectionEnd } = input
  const edit = plan(value, selectionStart, selectionEnd)
  input.focus()
  // Rewriting the whole range would turn the pills in it back into plain text.
  input.applyTextEdit(markdownTextEdit(value, edit))
}

export function applyMarkdownCommand(
  input: NativeChatComposerInput | null,
  command: MarkdownFormatCommand
): void {
  applyMarkdownPlan(input, (text, start, end) =>
    markdownFormatEdit(text, start, end, command, input?.pillRanges?.())
  )
}

/** A closing menu or popover hands focus to the message box instead of its toolbar button. */
export function returnFocusToComposer(
  event: Event,
  inputRef: RefObject<NativeChatComposerInput | null>
): void {
  event.preventDefault()
  // The closing surface still owns focus until its own close handling has run.
  setTimeout(() => inputRef.current?.focus())
}

/** What Tab and Shift+Tab do in the composer, for the indent buttons. */
export function indentMarkdown(input: NativeChatComposerInput | null, outdent: boolean): void {
  if (!input || input.disabled) {
    return
  }
  input.focus()
  const { value, selectionStart, selectionEnd } = input
  const edit = markdownKeyEdit(value, selectionStart, selectionEnd, 'Tab', outdent)
  if (edit) {
    input.applyTextEdit?.(edit)
  }
}
