import { expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import { remarkChatTables, rehypeChatTables, tableCsv, tableMarkdown } from './native-chat-table'

it('keeps each GFM source local to its block and excludes raw HTML tables', () => {
  const first = '| a | b |\r\n| :--- | ---: |\r\n| **值** | [link](https://example.org) |'
  const second = '| x | y |\n|---|---|\n| *em* | `a\\|b` |'
  const block = ['Intro', first, '<table><tr><td>raw</td></tr></table>', second, 'After'].join(
    '\n\n'
  )
  const parser = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkChatTables)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize)
    .use(rehypeChatTables)
  const html = parser.runSync(parser.parse(block), block)
  expect(
    html.children.flatMap((node) =>
      node.type === 'element' && node.tagName === 'table' ? [node.properties.chatTableSource] : []
    )
  ).toEqual([first, undefined, second])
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

it('writes UTF-8 with BOM, quoted line breaks and trailing empty columns', () => {
  const csv = tableCsv([
    ['海岸', 'a,b', '"quoted"', ''],
    ['', 'x\ry', 'x\ny', 'x\r\ny']
  ])
  expect(Array.from(new TextEncoder().encode(csv).slice(0, 3))).toEqual([239, 187, 191])
  expect(csv.slice(1)).toBe('海岸,"a,b","""quoted""",\r\n,"x\ry","x\ny","x\r\ny"')
})
