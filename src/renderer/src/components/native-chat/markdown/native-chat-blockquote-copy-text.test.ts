import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes } from 'mdast'
import { expect, it } from 'vitest'
import { nativeChatBlockquoteCopyText } from './native-chat-blockquote-copy-text'

function firstBlockquote(node: Nodes): Nodes | undefined {
  if (node.type === 'blockquote') {
    return node
  }
  return 'children' in node
    ? node.children.map(firstBlockquote).find((found) => found !== undefined)
    : undefined
}

function copyFirstQuote(markdown: string): string {
  const quote = firstBlockquote(unified().use(remarkParse).parse(markdown))
  return nativeChatBlockquoteCopyText(markdown, quote?.position)
}

it('copies the Markdown a quote holds without its markers, wherever the quote sits', () => {
  const draft = [
    'Thanks! It works on our side.',
    '',
    '1. **Paging.** `nextCursor` is always `null`.',
    '   It should be a string.',
    '',
    '> A nested quote stays quoted.'
  ].join('\n')
  const quoted = draft
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')

  expect(copyFirstQuote(`Send him this:\n\n${quoted}\n\nAfter the quote.`)).toBe(draft)
  // A quote inside a list item carries the item's indentation on every line.
  expect(copyFirstQuote(`- Step one:\n\n  > Line one\n  > Line two\n`)).toBe('Line one\nLine two')
})

it('keeps what is left of a tab after the marker, so a paragraph does not paste as code', () => {
  // `>` at column 0 takes one of the tab's three columns; two stay, short of code's four.
  expect(copyFirstQuote('>\tcode')).toBe('  code')
  // `>` at column 2 ends at column 3, so its tab spans one column and the marker takes it all.
  expect(copyFirstQuote('- item\n\n  >\tquoted')).toBe('quoted')
})

it('keeps a `>` that sits four columns past the quote as text on a lazy line', () => {
  // Four columns of indent make the line paragraph text, so its `>` is not a marker.
  expect(copyFirstQuote('> first\n    > literal')).toBe('first\n    > literal')
  // Inside a list item, the four columns count from the item's content column.
  expect(copyFirstQuote('- Step one:\n\n  > first\n      > literal')).toBe('first\n      > literal')
  // A nested quote's marker is still a marker, so the nested quote stays quoted.
  expect(copyFirstQuote('> first\n> > nested')).toBe('first\n> nested')
})
