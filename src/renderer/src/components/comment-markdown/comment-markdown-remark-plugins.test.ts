import type { Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Node } from 'unist'
import { describe, expect, it } from 'vitest'
import { remarkLineBreaks } from '@/lib/markdown/remark-line-breaks'
import { commentMarkdownRemarkPlugins } from './comment-markdown-remark-plugins'

// Exceeds V8's function-argument limit (~125k) when each newline expands into text + break nodes.
const MANY_LINE_BREAKS = 'a\n'.repeat(65_000)

function isMdastRoot(node: Node): node is Root {
  return node.type === 'root' && 'children' in node && Array.isArray(node.children)
}

function parseCommentMarkdown(markdown: string): Root {
  const processor = unified().use(remarkParse).use(commentMarkdownRemarkPlugins)
  const tree = processor.runSync(processor.parse(markdown), markdown)
  if (!isMdastRoot(tree)) {
    throw new Error(`Expected mdast root, got ${tree.type}`)
  }
  return tree
}

describe('commentMarkdownRemarkPlugins line breaks', () => {
  it('converts tens of thousands of single newlines in one paragraph without overflowing the call stack', () => {
    const tree = parseCommentMarkdown(MANY_LINE_BREAKS)
    const paragraph = tree.children[0]
    expect(paragraph?.type).toBe('paragraph')
    if (paragraph?.type === 'paragraph') {
      const breaks = paragraph.children.filter((child) => child.type === 'break')
      expect(breaks).toHaveLength(64_999)
      expect(paragraph.children).toHaveLength(129_999)
    }
  })

  it('splits LF, CRLF, CR, and nested phrasing newlines while leaving code blocks untouched', () => {
    const tree = parseCommentMarkdown('first\r\nsecond\n*em1\nem2*\n\n```\ncode1\ncode2\n```')

    expect(tree.children[0]).toMatchObject({
      type: 'paragraph',
      children: [
        { type: 'text', value: 'first' },
        { type: 'break' },
        { type: 'text', value: 'second' },
        { type: 'break' },
        {
          type: 'emphasis',
          children: [
            { type: 'text', value: 'em1' },
            { type: 'break' },
            { type: 'text', value: 'em2' }
          ]
        }
      ]
    })
    expect(tree.children[1]).toMatchObject({
      type: 'code',
      value: 'code1\ncode2'
    })
  })

  it('matches remark-breaks on leading, trailing, CR-only, and consecutive newlines in text nodes', () => {
    const tree: Root = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', value: 'plain' },
            { type: 'text', value: '\na\r\r\nb\n' }
          ]
        }
      ]
    }
    remarkLineBreaks()(tree)
    expect(tree.children[0]).toEqual({
      type: 'paragraph',
      children: [
        { type: 'text', value: 'plain' },
        { type: 'break' },
        { type: 'text', value: 'a' },
        { type: 'break' },
        { type: 'break' },
        { type: 'text', value: 'b' },
        { type: 'break' }
      ]
    })
  })
})
