import { expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import { visit } from 'unist-util-visit'
import { remarkChatMath } from '#shared/markdown/chat-markdown-math'
import { remarkChatTables, rehypeChatTables, tableCsv, tableMarkdown } from './native-chat-table'

function copiedTables(block: string): (string | undefined)[] {
  const parser = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkChatMath)
    .use(remarkChatTables)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize)
    .use(rehypeChatTables)
  const html = parser.runSync(parser.parse(block), block)
  const sources: (string | undefined)[] = []
  visit(html, 'element', (node) => {
    if (node.tagName === 'table') {
      const source = node.properties.chatTableSource
      sources.push(typeof source === 'string' ? source : undefined)
    }
  })
  return sources
}

it('keeps each GFM source local to its block and excludes raw HTML tables', () => {
  const first = '| a | b |\r\n| :--- | ---: |\r\n| **值** | [link](https://example.org) |'
  const second = '| x | y |\n|---|---|\n| *em* | `a\\|b` |'
  const block = ['Intro', first, '<table><tr><td>raw</td></tr></table>', second, 'After'].join(
    '\n\n'
  )
  expect(copiedTables(block)).toEqual([first, undefined, second])
})

it('keeps chat math in a standalone table copied from a quote', () => {
  const [copied] = copiedTables('> | a | b |\n> |---|---|\n> | $x^2$ | 2 |')
  expect(copied).toContain('$x^2$')
  const parsed = unified().use(remarkParse).use(remarkGfm).use(remarkChatMath).parse(copied)
  expect(parsed.children).toMatchObject([{ type: 'table' }])
})

it('copies only the first matching definition for each link and image used by a table', () => {
  const table = '| [docs][ref] | [again][REF] |\n|---|---|\n| ![icon][img] | 2 |'
  const block = [
    '[img]: https://example.org/icon.png "Icon"',
    table,
    '[ref]: https://example.org',
    '[ref]: https://example.org/duplicate',
    '[unused]: https://example.org/unused'
  ].join('\n\n')
  expect(copiedTables(block)).toEqual([
    `${table}\n\n[ref]: https://example.org\n[img]: https://example.org/icon.png "Icon"`
  ])
})

it('serializes alignment and formatting when the original offsets are unavailable', () => {
  const table = unified().use(remarkParse).use(remarkGfm).parse('|a|b|\n|:-|-:|\n|**x**|y|')
    .children[0]
  if (table.type !== 'table') {
    throw new Error('Expected a GFM table')
  }
  expect(tableMarkdown({ ...table, position: undefined }, '')).toBe(
    '| a     |  b |\n| :---- | -: |\n| **x** |  y |'
  )
})

it('copies a quoted table as a standalone GFM table without quote markers', () => {
  const parser = unified().use(remarkParse).use(remarkGfm)
  const source = '> | a | b |\n> |---|---|\n> | 1 | 2 |'
  const quote = parser.parse(source).children[0]
  if (quote.type !== 'blockquote' || quote.children[0].type !== 'table') {
    throw new Error('Expected a quoted GFM table')
  }
  const copied = tableMarkdown(quote.children[0], source)
  expect(parser.parse(copied).children).toMatchObject([
    { type: 'table', children: [{ type: 'tableRow' }, { type: 'tableRow' }] }
  ])
})

it('exports formula-like cells as text while preserving signed numbers', () => {
  const csv = tableCsv([
    ['=1+1', '+cmd', '-1+1', '@SUM(A1)', '\t=1'],
    ['  =SUM(1,2)', '\ttext', '\rtext', '-42', '-3.14', '+12.5']
  ])
  expect(csv).toBe(
    "\uFEFF'=1+1,'+cmd,'-1+1,'@SUM(A1),'\t=1\r\n\"'  =SUM(1,2)\",'\ttext,\"'\rtext\",-42,-3.14,+12.5"
  )
})

it('writes UTF-8 with BOM, quoted line breaks and trailing empty columns', () => {
  const csv = tableCsv([
    ['海岸', 'a,b', '"quoted"', ''],
    ['', 'x\ry', 'x\ny', 'x\r\ny']
  ])
  expect(Array.from(new TextEncoder().encode(csv).slice(0, 3))).toEqual([239, 187, 191])
  expect(csv.slice(1)).toBe('海岸,"a,b","""quoted""",\r\n,"x\ry","x\ny","x\r\ny"')
})
