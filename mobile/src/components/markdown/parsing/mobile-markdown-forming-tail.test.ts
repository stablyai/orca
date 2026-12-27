import { describe, expect, it } from 'vitest'
import type { Nodes } from 'mdast'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function drawn(
  source: string,
  growing: boolean,
  chatMath = false
): { types: string[]; text: string } {
  const types: string[] = []
  let text = ''
  const walk = (node: Nodes): void => {
    types.push(node.type)
    if ('value' in node && typeof node.value === 'string') {
      text += `${node.value}\n`
    }
    if ('children' in node) {
      node.children.forEach(walk)
    }
  }
  walk(parseMobileMarkdownTree(source, growing, chatMath))
  return { types, text }
}

describe('forming tail while a reply grows', () => {
  it('never drops text from a settled reply', () => {
    expect(drawn('Intro\n\n| File | Change |', false).text).toContain('| File | Change |')
    expect(
      drawn('Done:\n\n- one\n-', false).types.filter((type) => type === 'listItem')
    ).toHaveLength(2)
  })
})
