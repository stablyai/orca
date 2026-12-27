import { expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

it('separates Markdown delimiters from literal URL and file path characters', () => {
  const source =
    '**https://example.com/pull/2**: https://example.com/a_?_ and ./fixtures/_www.example.com_:42'
  expect(parseMobileMarkdownTree(source, false, true).children[0]).toMatchObject({
    children: [
      { type: 'strong', children: [{ type: 'link', url: 'https://example.com/pull/2' }] },
      { type: 'text', value: ': ' },
      { type: 'link', url: 'https://example.com/a_?_' },
      { type: 'text', value: ' and ./fixtures/_www.example.com_:42' }
    ]
  })
})
