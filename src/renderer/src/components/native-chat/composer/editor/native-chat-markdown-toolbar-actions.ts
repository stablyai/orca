import type { RefObject } from 'react'
import { markdownKeyEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import { parsedStructure } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-tree'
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

/** The empty pair a style button last added at a bare caret, in the composer it was added to,
 *  while the text is still as it left it. */
let placeholder: {
  input: NativeChatComposerInput
  command: MarkdownFormatCommand
  text: string
  caret: number
} | null = null

export function applyMarkdownCommand(
  input: NativeChatComposerInput | null,
  command: MarkdownFormatCommand
): void {
  applyMarkdownPlan(input, (text, start, end) => {
    // Only the pair this button just added comes off at a bare caret; any other `**` is text.
    const tracked =
      start === end &&
      placeholder?.input === input &&
      placeholder.command === command &&
      placeholder.text === text &&
      placeholder.caret === start
    const edit = markdownFormatEdit(text, start, end, command, input?.pillRanges?.(), tracked)
    const added = start === end && edit.from === edit.to && edit.insert.length > 0
    placeholder =
      added && input
        ? {
            input,
            command,
            text: text.slice(0, edit.from) + edit.insert + text.slice(edit.to),
            caret: edit.selectionStart
          }
        : null
    return edit
  })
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
  const edit = markdownKeyEdit(value, selectionStart, selectionEnd, 'Tab', outdent, parsedStructure)
  if (edit) {
    input.applyTextEdit?.(edit)
  }
}
