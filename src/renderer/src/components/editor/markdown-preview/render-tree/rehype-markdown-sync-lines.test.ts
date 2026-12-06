import { describe, expect, it } from 'vitest'
import { rehypeMarkdownSyncLines } from './rehype-markdown-sync-lines'

describe('rehypeMarkdownSyncLines', () => {
  it('stamps source lines on top-level elements only', () => {
    const tree = {
      type: 'root',
      children: [
        { type: 'element', position: { start: { line: 1 }, end: { line: 2 } }, properties: {} },
        { type: 'text', position: { start: { line: 3 }, end: { line: 3 } } },
        {
          type: 'element',
          position: { start: { line: 4 }, end: { line: 9 } },
          properties: { id: 'x' },
          children: [{ type: 'element', position: { start: { line: 5 }, end: { line: 5 } } }]
        }
      ]
    }
    rehypeMarkdownSyncLines()(tree)
    expect(tree.children[0]).toMatchObject({
      properties: { dataSyncLine: 1, dataSyncEndLine: 2 }
    })
    expect(tree.children[1]).not.toHaveProperty('properties')
    expect(tree.children[2]).toMatchObject({
      properties: { id: 'x', dataSyncLine: 4, dataSyncEndLine: 9 }
    })
    expect(tree.children[2].children?.[0]).not.toHaveProperty('properties')
  })

  it('skips elements without a source position', () => {
    const tree = { type: 'root', children: [{ type: 'element', properties: {} }] }
    rehypeMarkdownSyncLines()(tree)
    expect(tree.children[0].properties).toEqual({})
  })
})
