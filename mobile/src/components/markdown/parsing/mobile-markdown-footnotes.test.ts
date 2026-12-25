import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

describe('parseMobileMarkdownTree footnotes', () => {
  it('keeps regex character classes literal and resolves reference-style footnotes', () => {
    expect(
      parseMobileMarkdownTree('Why does ^[0-9]{6}$ reject 12345?', false, true).children
    ).toEqual([
      {
        type: 'paragraph',
        children: [{ type: 'text', value: 'Why does ^[0-9]{6}$ reject 12345?' }]
      }
    ])

    expect(parseMobileMarkdownTree('x[^1]\n\n[^1]: note', false, true).children).toEqual([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: 'x' },
          { type: 'footnoteReference', identifier: '1', label: '1' }
        ]
      },
      {
        type: 'footnoteDefinition',
        identifier: '1',
        label: '1',
        children: [{ type: 'paragraph', children: [{ type: 'text', value: 'note' }] }]
      }
    ])
  })
})
