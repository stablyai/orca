import type { Blockquote, Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function firstQuote(node: Nodes): Blockquote | undefined {
  if (node.type === 'blockquote') {
    return node
  }
  if (!('children' in node)) {
    return undefined
  }
  for (const child of node.children) {
    const quote = firstQuote(child)
    if (quote) {
      return quote
    }
  }
  return undefined
}

const quoteOf = (markdown: string): Blockquote | undefined =>
  firstQuote(parseMobileMarkdownTree(markdown, false))

describe('parseMobileMarkdownTree GitHub callouts', () => {
  it.each([
    ['a line ending in two spaces (hard break)', '> [!NOTE]  \n> Body', 'note'],
    ['a line ending in a tab', '> [!TIP]\t\n> Body', 'tip'],
    ['a line ending in a backslash hard break', '> [!NOTE]\\\n> Body', 'note'],
    [
      'a quote inside a <details> HTML block',
      '<details>\n<summary>s</summary>\n> [!NOTE]\n> Body\n</details>',
      'note'
    ],
    [
      'a separate quote block inside a details section',
      '<details>\n<summary>s</summary>\n\n> [!NOTE]\n> Body\n\n</details>',
      'note'
    ],
    ['a quote after an HTML comment line', '> <!-- c -->\n> [!NOTE]\n> Body', 'note']
  ])('reads the marker in %s', (_case, markdown, kind) => {
    const quote = quoteOf(markdown)
    expect(quote?.data?.callout).toBe(kind)
    expect(quote?.children).toEqual([
      { type: 'paragraph', children: [{ type: 'text', value: 'Body' }] }
    ])
  })

  it.each([
    ['an inline <br> on the marker line', '> [!NOTE]<br>aside'],
    ['a space before a backslash hard break on the marker line', '> [!NOTE] \\\n> Body'],
    ['inline text on the marker line', '> [!NOTE] aside'],
    ['an HTML comment before the marker', '> <!-- c -->[!NOTE]\n> Body'],
    ['a <b> line above the marker', '> <b>\n> [!NOTE]\n> Body'],
    ['a <br> line above the marker', '> <br>\n> [!NOTE]\n> Body']
  ])('keeps a quote with %s a plain quote, as desktop does', (_case, markdown) => {
    expect(quoteOf(markdown)?.data?.callout).toBeUndefined()
  })
})
