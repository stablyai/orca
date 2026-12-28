import { describe, expect, it } from 'vitest'
import type { Element, RootContent } from 'hast'
import { splitMarkdownPreviewTable } from './markdown-preview-table-chunks'

function textRow(tagName: 'th' | 'td', values: string[], line: number): Element {
  return {
    type: 'element',
    tagName: 'tr',
    properties: {},
    position: { start: { line, column: 1 }, end: { line, column: 1 } },
    children: values.map((value) => ({
      type: 'element',
      tagName,
      properties: {},
      children: [{ type: 'text', value }]
    }))
  }
}

function chunkedTable(headers: string[]): RootContent[] {
  const table: RootContent = {
    type: 'element',
    tagName: 'table',
    properties: {},
    children: [
      {
        type: 'element',
        tagName: 'thead',
        properties: {},
        children: [textRow('th', headers, 2)]
      },
      {
        type: 'element',
        tagName: 'tbody',
        properties: {},
        children: Array.from({ length: 900 }, (_, index) => textRow('td', ['x', 'y'], index + 4))
      }
    ]
  }
  return splitMarkdownPreviewTable(table)
}

describe('splitMarkdownPreviewTable', () => {
  it('keeps the column label on a code point boundary when the 512 code unit cut lands inside an emoji', () => {
    const chunks = chunkedTable([`${'a'.repeat(511)}😀`, 'second'])

    expect(chunks.length).toBeGreaterThan(1)
    const first = chunks[0]!
    expect(first.type).toBe('element')
    const label = first.type === 'element' ? first.properties.ariaLabel : undefined
    expect(label).toBe('a'.repeat(511))
    expect(String(label).isWellFormed()).toBe(true)
  })
})
