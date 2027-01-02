import type { Code } from 'mdast'
import type MarkdownIt from 'markdown-it'

export type Token = ReturnType<MarkdownIt['parse']>[number]

/** Whether a code block's closing fence has arrived; an unclosed one is still streaming in. */
export function codeFenceClosed(node: Code): boolean {
  return !('closed' in node) || node.closed !== false
}

/** The block's lines in the message; `within` holds the ones the token's text was taken from. */
export function blockPosition({ map }: Token, within: Code['position']): Code['position'] {
  if (!map) {
    return undefined
  }
  const first = within?.start.line ?? 1
  // HTML gains lines as it is turned into Markdown, and must not run into the blocks after it.
  const inside = (line: number) => Math.min(line, within?.end.line ?? line)
  return {
    start: { line: inside(first + map[0]), column: 1 },
    end: { line: inside(first + map[1] - 1), column: 1 }
  }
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
