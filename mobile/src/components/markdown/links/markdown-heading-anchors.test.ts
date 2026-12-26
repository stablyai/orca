import type { Heading, Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from '../parsing/mobile-markdown-tree'
import { headingForAnchor } from './markdown-heading-anchors'

/** Which heading, counted in document order, the anchor names; -1 for none. */
function headingIndex(markdown: string, anchor: string): number {
  const root = parseMobileMarkdownTree(markdown, false)
  const headings: Heading[] = []
  const walk = (node: Nodes): void => {
    if (node.type === 'heading') {
      headings.push(node)
    } else if ('children' in node) {
      node.children.forEach(walk)
    }
  }
  walk(root)
  const heading = headingForAnchor(root, anchor)
  return heading ? headings.indexOf(heading) : -1
}

describe('headingForAnchor', () => {
  // Ids as desktop's github-slugger gives them for the same headings.
  it.each([
    ['# Install\n## Install\n> ### Install', 'install-2', 2],
    ['# a-1\n# a\n# a', 'a-2', 2],
    ['## Q&A: what? (FAQ)', 'qa-what-faq', 0],
    ['## `npm install` and [docs](https://x.y) ![logo](l.png)', 'npm-install-and-docs-', 0],
    ['## 🚀 Café ⓐ ½', '-café-ⓐ-', 0],
    ['## Café', 'caf%C3%A9', 0],
    ['## Install', 'Install', -1],
    ['# 🚀', '', -1]
  ])('finds %j for #%s', (markdown, anchor, index) => {
    expect(headingIndex(markdown, anchor)).toBe(index)
  })
})
