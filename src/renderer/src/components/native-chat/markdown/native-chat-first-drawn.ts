import { isTextBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { endsNativeChatWord } from '#shared/native-chat/transcript/row-content/native-chat-text-reveal'
import { nativeChatReplyMayGrow } from '#shared/native-chat/transcript/turns/native-chat-quiet-turns'

const INDENTED_CODE = /^(?:[ \t]*\r?\n)*(?: {4}| {0,3}\t)[ \t]*(?=\S)/
const OPENING_FENCE = /^[\s>]*(?:`{3,}[^`\n]*|~{3,}[^\n]*)(?:\n\s*|$)/
// A backslash draws itself or the mark it escapes, unless the line ends there.
const LEADING_MARKS = /^(?:[\s>#*_~`|+=[\]-]|!(?=\[|$)|\\(?=\n|$))*/

/** Where a growing reply's first drawn character is, or -1 while its text is only Markdown syntax or
 *  a code block with no code. Reads no further than that character. */
function firstDrawnAt(text: string): number {
  const prefix = INDENTED_CODE.exec(text) ?? OPENING_FENCE.exec(text) ?? LEADING_MARKS.exec(text)
  const at = prefix?.[0].length ?? 0
  return at < text.length ? at : -1
}

function nativeChatTextDrawsNothing(text: string): boolean {
  return firstDrawnAt(text) === -1
}

/** Where the first word a growing reply draws ends, or 0 while its text draws nothing yet. */
export function nativeChatFirstDrawnEnd(text: string): number {
  let end = firstDrawnAt(text) + 1
  while (end > 0 && end < text.length && !endsNativeChatWord(text[end]!)) {
    end += 1
  }
  return end
}

/** A reply still growing whose text draws nothing yet. */
export function nativeChatReplyUndrawn(row: NativeChatMessage): boolean {
  return (
    row.role === 'assistant' &&
    nativeChatReplyMayGrow(row) &&
    row.blocks.every(
      (block) =>
        isTextBlock(block) &&
        block.presentation === undefined &&
        nativeChatTextDrawsNothing(block.text)
    )
  )
}
