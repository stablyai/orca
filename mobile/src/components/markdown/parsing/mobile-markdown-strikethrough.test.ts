import type { Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import { plainText } from './mobile-markdown-plain-text'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function struck(source: string, chatMath: boolean): string[] {
  const spans: string[] = []
  const walk = (node: Nodes): void => {
    if (node.type === 'delete') {
      spans.push(plainText(node))
    }
    if ('children' in node) {
      node.children.forEach(walk)
    }
  }
  walk(parseMobileMarkdownTree(source, false, chatMath))
  return spans
}

describe('strikethrough', () => {
  // What desktop's gfm() strikes in the same GitHub text.
  it.each([
    ['~one~ and ~~two~~', ['one', 'two']],
    ['a ~~b~~~ c', []],
    ['~a ~~b~ c~~', ['a ~~b']]
  ])('strikes %j in GitHub text like desktop', (source, spans) => {
    expect(struck(source, false)).toEqual(spans)
  })

  it('keeps single tildes as text in chat, like desktop chat', () => {
    expect(struck('1~2 and 3~4, ~~done~~', true)).toEqual(['done'])
  })
})
