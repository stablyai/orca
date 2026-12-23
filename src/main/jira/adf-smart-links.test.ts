import { expect, it } from 'vitest'
import { adfToMarkdownText } from './adf-markdown'
import { markdownToAdf } from './markdown-adf'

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
