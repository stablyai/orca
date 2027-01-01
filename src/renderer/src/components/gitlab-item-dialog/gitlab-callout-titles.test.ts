import type { Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { commentMarkdownRemarkPlugins } from '#shared/markdown/comment-markdown-remark-plugins'
import { remarkGitLabCalloutTitles } from './gitlab-callout-titles'

const processor = unified()
  .use(remarkParse)
  .use(commentMarkdownRemarkPlugins)
  .use(remarkGitLabCalloutTitles)

/** The first quote's alert title, and what stays in its body. */
function alert(source: string): { title: unknown; body: string } {
  const tree: Root = processor.parse(source)
  processor.runSync(tree, source)
  const quote = tree.children[0]
  return quote?.type === 'blockquote'
    ? {
        title: quote.data?.hProperties?.dataCalloutTitle,
        body: JSON.stringify(quote.children)
      }
    : { title: undefined, body: '' }
}

it.each([
  ['Data deletion', 'Data deletion'],
  ['Merge after `main` is **green**', 'Merge after main is green'],
  ['See https://example.com/a now', 'See https://example.com/a now'],
  ['[docs](https://example.com "T") <!-- hidden -->', '[docs](https://example.com "T")'],
  ['![logo][ref] and [docs][ref]', '![logo][ref] and [docs][ref]'],
  ['<script>x</script>', '<script>x</script>']
])('reads the marker line %j as the title and keeps the body', (line, title) => {
  const read = alert(`> [!warning] ${line}\n> Kept body.\n\n[ref]: https://example.com/a.png`)
  expect(read.title).toBe(title)
  expect(read.body).toContain('Kept body.')
})

it.each([
  '**Data deletion\n> [Back up first](https://example.com/backup)**',
  '![Data\n> deletion](https://example.com/backup)'
])('keeps the quote whole when %j crosses the marker line', (text) => {
  const read = alert(`> [!warning] ${text}`)
  expect(read.title).toBeUndefined()
  expect(read.body).toContain('https://example.com/backup')
})
