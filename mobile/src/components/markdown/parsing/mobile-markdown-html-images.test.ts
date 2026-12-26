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
  it.each([
    'Setup Screens/Install dialog.png',
    'assets/logo.svg',
    '/assets/logo.svg',
    'https://example.com/logo.svg'
  ])('draws %s', (src) => {
    expect(imageUrls(src)).toEqual([src])
  })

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
