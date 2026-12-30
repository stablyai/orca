import type { Code } from 'mdast'
import type MarkdownIt from 'markdown-it'

export type Token = ReturnType<MarkdownIt['parse']>[number]

/** Whether a code block's closing fence has arrived; an unclosed one is still streaming in. */
export function codeFenceClosed(node: Code): boolean {
  return !('closed' in node) || node.closed !== false
}

/** The block's lines in the message; `above` counts the ones before the text the token was read from. */
export function blockPosition({ map }: Token, above: number): Code['position'] {
  return map
    ? { start: { line: above + map[0] + 1, column: 1 }, end: { line: above + map[1], column: 1 } }
    : undefined
}

export function codeNode(
  token: Token,
  lines: readonly string[],
  /** So a reader's choice on the block outlives re-parses. */
  position: Code['position']
): Code & { closed: boolean } {
  const [start, end] = token.map ?? [0, 0]
  if (token.type !== 'fence') {
    return {
      type: 'code',
      lang: null,
      value: token.content.replace(/\n$/, ''),
      closed: true,
      position
    }
  }
  // A fence inside a quote carries the quote's marker on its closing line.
  const closing = end - start > 1 ? (lines[end - 1] ?? '').replace(/^[\s>]*/, '').trim() : ''
  return {
    type: 'code',
    position,
    lang: token.info.trim().split(/\s+/)[0] || null,
    value: token.content.replace(/\n$/, ''),
    closed:
      closing.length >= token.markup.length &&
      [...closing].every((char) => char === token.markup[0])
  }
}
