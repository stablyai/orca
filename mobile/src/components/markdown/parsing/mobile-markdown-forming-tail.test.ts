import { describe, expect, it } from 'vitest'
import type { Nodes } from 'mdast'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function drawn(source: string, growing: boolean): { types: string[]; text: string } {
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
  walk(parseMobileMarkdownTree(source, growing))
  return { types, text }
}

describe('forming tail while a reply grows', () => {
  it('holds back pipe rows until the delimiter row makes them a table', () => {
    const forming = drawn('Intro\n\n| File | Change |', true)
    expect(forming.types).not.toContain('table')
    expect(forming.text).not.toContain('|')

    expect(drawn('Intro\n\n| File | Change |\n| --- | --- |\n| a.ts | b |', true).types).toContain(
      'table'
    )
  })

  it('holds back a marker that has no word yet', () => {
    expect(drawn('Done:\n\n- one\n- ', true).text).toBe('Done:\none\n')
    expect(drawn('Done:\n\n##', true).types).not.toContain('heading')
  })

  it('holds back a quoted table and a bare item after earlier code', () => {
    expect(drawn('> Note\n>\n> | File | Change |', true).text).not.toContain('|')
    expect(
      drawn('- one\n\n  ```\n  x\n  ```\n- ', true).types.filter((t) => t === 'listItem')
    ).toHaveLength(1)
    expect(drawn('- one\n\n  ```\n  x\n  ```\n- ', true).text).not.toContain('-')
    expect(drawn('- | A | B |', true).text).not.toContain('|')
    expect(drawn('>   > | A | B |', true).text).not.toContain('|')
    expect(drawn('- ##', true).types).not.toContain('heading')
  })

  it('reads past a bare quote marker and keeps real text', () => {
    expect(drawn('> | A | B |\n>', true).text).not.toContain('|')
    expect(drawn('Done:\n\n[x]', true).text).toContain('[x]')
    expect(drawn('- `*`', true).text).toContain('*')
  })

  it('keeps code lines and finished breaks at any depth', () => {
    expect(drawn('- item\n\n  ```\n  ##', true).text).toContain('##')
    expect(drawn('```ts\nconst a = 1\n--', true).text).toBe('const a = 1\n--\n')
    expect(drawn('```ts\nconst a = ', true).text).toBe('const a = \n')
    expect(drawn('    const a = **bold', true).text).toBe('const a = **bold\n')
    expect(drawn('Done.\n\n***', true).types).toContain('thematicBreak')
    expect(drawn('- item\n\n  ***', true).types).toContain('thematicBreak')
  })

  it('keeps a pipe line inside inline code, and holds back a table after it', () => {
    expect(drawn('`a\n|b`', true).text).toBe('a |b\n')
    expect(drawn('`a\nb`\n| A | B |', true).text).toBe('a b\n')
    expect(drawn('`x`\n| A | B |', true).text).toBe('x\n')
    expect(drawn('`a\nb`\n| `x` | B |', true).text).toBe('a b\n')
    expect(drawn('`a\n|b` and `a |b`', true).text).toBe('a |b\n and \na |b\n')
    expect(drawn('`` a\nb ``\n| `` x` `` | B |', true).text).toBe('a b\n')
    expect(drawn('`x` and `a\n| b`', true).text).toContain('a | b')
  })

  it('keeps the last line when a lone CR earlier shifts the line maps', () => {
    expect(drawn('A\rB\n\n- first\n\n  | A |\n\n  words', true).text).toContain('words')
  })

  it('never drops text from a settled reply', () => {
    expect(drawn('Intro\n\n| File | Change |', false).text).toContain('| File | Change |')
    expect(
      drawn('Done:\n\n- one\n-', false).types.filter((type) => type === 'listItem')
    ).toHaveLength(2)
  })
})
