import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes } from 'mdast'
import { expect, it } from 'vitest'
import { nativeChatBlockquoteCopyText } from './native-chat-blockquote-copy-text'
import {
  QUOTE_CONTAINER_COLUMN_PROPERTY,
  readQuoteContainerColumn,
  remarkNativeChatQuoteContainerColumn
} from './native-chat-blockquote-container-column'

function firstBlockquote(node: Nodes): Nodes | undefined {
  if (node.type === 'blockquote') {
    return node
  }
  return 'children' in node
    ? node.children.map(firstBlockquote).find((found) => found !== undefined)
    : undefined
}

function copyFirstQuote(markdown: string): string {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkNativeChatQuoteContainerColumn)
  const tree = processor.parse(markdown)
  // The plugin marks quotes in place, so the parsed tree carries its columns after the run.
  processor.runSync(tree, markdown)
  const quote = firstBlockquote(tree)
  const column = quote?.data?.hProperties?.[QUOTE_CONTAINER_COLUMN_PROPERTY]
  return nativeChatBlockquoteCopyText(markdown, quote?.position, readQuoteContainerColumn(column))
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

it('counts the four columns from the list item content, not from an indented quote', () => {
  // The item's content starts at column 2, so six columns is a lazy line and five is a marker.
  expect(copyFirstQuote('- item\n\n    > first\n      > literal')).toBe('first\n      > literal')
  expect(copyFirstQuote('- item\n\n    > first\n     > second')).toBe('first\nsecond')
  // A quote on the item's first line starts at the item's content column.
  expect(copyFirstQuote('1.  > first\n        > literal')).toBe('first\n        > literal')
})

it('removes the opening marker of a quote that starts on a footnote label line', () => {
  // The footnote content column is 4, but the opening `>` sits after the label at column 9.
  expect(copyFirstQuote('[^long]: > first\n    > second\n\nref [^long]')).toBe('first\nsecond')
  // Later lines still count from the footnote content column, so a lazy `>` stays text.
  expect(copyFirstQuote('[^long]: > first\n        > literal\n\nref [^long]')).toBe(
    'first\n        > literal'
  )
})

it('removes the markers after a bare CR or CRLF line ending, which Markdown reads as a line break', () => {
  expect(copyFirstQuote('> first\r> second')).toBe('first\rsecond')
  expect(copyFirstQuote('> first\r\n> second')).toBe('first\r\nsecond')
  // The opening `>` sits at column 3, after the bare CR, so its tab keeps three columns.
  expect(copyFirstQuote('1. item\r\r   >\tquoted')).toBe('   quoted')
  // A list item after a bare CR starts its content at column 2, so six columns is a lazy line.
  expect(copyFirstQuote('- prior\r- > first\r      > literal')).toBe('first\r      > literal')
})
