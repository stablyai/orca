import { expect, it } from 'vitest'
import { adfToMarkdownText } from './adf-markdown'
import { markdownToAdf } from './markdown-adf'

it('preserves IPv6 host brackets when reading back a labeled link', async () => {
  const source = '[Dev server](http://[::1]:3000/health)'
  expect(adfToMarkdownText(await markdownToAdf(source))).toBe(source)
  expect(adfToMarkdownText(await markdownToAdf('[User](https://[abc]:80@example.org/path)'))).toBe(
    '[User](https://%5Babc%5D:80@example.org/path)'
  )
})

it.each([
  'https://en.wikipedia.org/wiki/Yahoo!',
  'https://example.com/share/aB3_',
  'https://example.com/wiki/移行（手順）'
])('keeps the complete Jira smart link destination %s', async (url) => {
  const markdown = adfToMarkdownText({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url } }] }]
  })

  expect(await markdownToAdf(markdown)).toMatchObject({
    content: [
      { content: [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }] }
    ]
  })
})
