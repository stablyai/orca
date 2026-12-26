import type { Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function imageUrls(src: string): string[] {
  const urls: string[] = []
  const walk = (node: Nodes): void => {
    if (node.type === 'image') {
      urls.push(node.url)
    }
    if ('children' in node) {
      node.children.forEach(walk)
    }
  }
  walk(
    parseMobileMarkdownTree(
      `<img src="${src}" alt="Logo" width="200">`,
      false,
      false,
      undefined,
      true
    )
  )
  return urls
}

describe('document <img> sources', () => {
  it.each(['assets/logo.svg', '/assets/logo.svg', 'https://example.com/logo.svg'])(
    'draws %s',
    (src) => {
      expect(imageUrls(src)).toEqual([src])
    }
  )

  it.each([
    '//server/logo.svg',
    '/\\server/logo.svg',
    'file:///assets/logo.svg',
    'http://example.com/logo.svg',
    'data:image/svg+xml,x'
  ])('keeps the alt text for %s', (src) => {
    expect(imageUrls(src)).toEqual([])
  })
})

it('reads links in a header’s indented HTML as links, never as code', () => {
  const header = `<div align="center">
  <p>
    Fast terminal emulator.
    <br />
    <a href="https://example.com/docs">Docs</a>
    ·
    <a href="https://example.com/issues">
      Report<br />
      <br />
      a bug
    </a>
  </p>
</div>`
  expect(parseMobileMarkdownTree(header, false).children).toEqual([
    { type: 'paragraph', children: [{ type: 'text', value: 'Fast terminal emulator.' }] },
    {
      type: 'paragraph',
      children: [
        {
          type: 'link',
          url: 'https://example.com/docs',
          children: [{ type: 'text', value: 'Docs' }]
        },
        { type: 'text', value: '\n·\n' },
        {
          type: 'link',
          url: 'https://example.com/issues',
          children: [{ type: 'text', value: 'Report\na bug' }]
        }
      ]
    }
  ])
})
