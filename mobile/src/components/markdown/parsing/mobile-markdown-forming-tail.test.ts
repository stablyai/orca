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
  it('holds back pipe rows until the delimiter row makes them a table', () => {
    const tables: [string, number, string][] = [
      ['Intro\n\n| File | Change |\n| --- | --- |', 'Intro\n\n|'.length, 'Intro\n'],
      ['Intro\n\n| File | Change |\n--- | ---', 'Intro\n\n|'.length, 'Intro\n'],
      ['Intro\n\n| File |\n--', 'Intro\n\n|'.length, 'Intro\n'],
      ['> Note\n>\n>\t| File | Change |\n>\t| --- | --- |', '> Note\n>\n>\t|'.length, 'Note\n'],
      ['> Note\n>\n> | File | Change |\n> --- | ---', '> Note\n>\n> |'.length, 'Note\n'],
      ['- | File | Change |\n  --- | ---', '- |'.length, '']
    ]
    for (const [table, start, before] of tables) {
      let sawTable = false
      for (let i = start; i <= table.length; i += 1) {
        const forming = drawn(table.slice(0, i), true)
        if (forming.types.includes('table')) {
          sawTable = true
        } else {
          expect(sawTable).toBe(false)
          expect(forming.text).toBe(before)
        }
      }
      expect(sawTable).toBe(true)
    }

    expect(drawn('Intro\n\n| File | Change |\n:--- |', true).text).toBe('Intro\n')
    expect(drawn('Intro\n\n| File | Change |\n| --- | :', true).text).toBe('Intro\n')
    expect(drawn('Intro\n\n| a \\| b | c |\n| --- |', true).text).toBe('Intro\n')
    expect(drawn('- | File |\n  --', true).types).toContain('table')
    expect(drawn('Intro\n\n| File | Change |\n| --- | --- |\n| a.ts | b |', true).types).toContain(
      'table'
    )
  })

  it('keeps non-table pipe lines visible while a reply grows', () => {
    expect(drawn('Allowed types\n| string\n| number', true).text).toBe('Allowed types\n| string\n')
    expect(drawn('Allowed types\n| string\n| number\n| boolean', true).text).toBe(
      'Allowed types\n| string\n| number\n'
    )
    expect(drawn('| string\n| number\n| boolean', true).text).toBe('| string\n| number\n')
    expect(drawn('Allowed types\n| string\n| number\n\n', true).text).toBe(
      'Allowed types\n| string\n| number\n'
    )
    expect(drawn('| string\n| number\n| A | B |\n| --- |', true).text).toBe('| string\n| number\n')
    expect(drawn('Intro\n    | A | B |\n    | --- |', true).text).toBe(
      'Intro\n| A | B |\n| --- |\n'
    )
    expect(drawn('Intro\n\t| A | B |\n\t| --- |', true).text).toBe('Intro\n| A | B |\n| --- |\n')
    expect(drawn('Intro\n\n| A |\n| --- | ---', true).text).toBe('Intro\n| A |\n')
    expect(drawn('Intro\n\n| a \\| b |\n| --- | ---', true).text).toBe('Intro\n| a | b |\n')
    expect(drawn('Intro\n\n| A | B |\n| --- ||', true).text).toBe('Intro\n| A | B |\n')
    expect(drawn('Intro\n\n| A | B |\n| : ', true).text).toBe('Intro\n| A | B |\n')
    expect(drawn('Intro\n\n| A | B |\n| --- |\n', true).text).toBe('Intro\n| A | B |\n')
    expect(drawn('Intro\r\n\r\n| A | B |\r\n| --- |\r', true).text).toBe('Intro\n| A | B |\n')
    expect(drawn('> Note\n>\n> | string\n> | number', true).text).toBe('Note\n| string\n')
    expect(drawn('> | A | B |\n| --- |', true).text).toBe('| A | B |\n| --- |\n')
    expect(drawn('- | A | B |\n| --- |', true).text).toBe('| A | B |\n| --- |\n')
    expect(drawn('> | A | B |\n>\n>', true).text).toBe('| A | B |\n')
    expect(drawn('- | string\n  | number', true).text).toBe('| string\n')
  })

  it('holds back a marker that has no word yet', () => {
    expect(drawn('Done:\n\n- one\n- ', true).text).toBe('Done:\none\n')
    expect(drawn('Done:\n\n##', true).types).not.toContain('heading')
  })

  it('holds back a quoted table and a bare item after earlier code', () => {
    expect(drawn('> Note\n>\n> | File | Change |', true).text).not.toContain('|')
    expect(drawn('> Note\n>\n> | File | Change |\n> | --- |', true).text).toBe('Note\n')
    expect(drawn('> Note\n>\n>  > | File | Change |\n>  >', true).text).toBe('Note\n')
    expect(drawn('10. > | A | B |\n    >', true).text).toBe('')
    expect(drawn(`${'> '.repeat(30)}x`, true).text).toBe('x\n')
    expect(drawn('- | A | B |\n  | --- |', true).text).toBe('')
    expect(drawn('- item\n  \t| A | B |\n  \t| --- |', true).text).toBe('item\n')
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
    expect(drawn('`a\n| A | B |`\n| --- |', true).text).toBe('a | A | B |\n')
  })

  it('keeps the last line when a lone CR earlier shifts the line maps', () => {
    expect(drawn('A\rB\n\n- first\n\n  | A |\n\n  words', true).text).toContain('words')
  })

  it('closes forming emphasis after finished math and after math-like code', () => {
    const plain = drawn('Plain prefix **partial', true, true)
    expect(plain.types).toContain('strong')
    expect(plain.text).not.toContain('**partial')

    const closed = drawn('Earlier \\(x\\) **partial', true, true)
    expect(closed.types).toContain('inlineMath')
    expect(closed.types).toContain('strong')
    expect(closed.text).not.toContain('**partial')

    const subscript = drawn('See \\(x_i\\) **partial', true, true)
    expect(subscript.types).toContain('inlineMath')
    expect(subscript.types).toContain('strong')
    expect(subscript.text).toContain('x_i')

    const display = drawn('Earlier \\[x\\] **partial', true, true)
    expect(display.types).toContain('strong')
    expect(display.text).not.toContain('**partial')

    const coded = drawn('Earlier `\\(foo` **partial', true, true)
    expect(coded.types).toContain('strong')
    expect(coded.text).toContain('foo')
    expect(coded.text).not.toContain('**partial')
  })

  it('leaves an unfinished chat formula as typed while emphasis is still open', () => {
    const inline = drawn('Earlier \\(x_i **partial', true, true)
    expect(inline.types).not.toContain('strong')
    expect(inline.text).toContain('x_i')
    expect(inline.text).toContain('**partial')

    const tilde = drawn('Earlier \\(20~25 **partial', true, true)
    expect(tilde.text).toContain('20~25')
    expect(tilde.text).not.toContain('20\\~25')

    const display = drawn('Earlier \\[x_i **partial', true, true)
    expect(display.types).not.toContain('strong')
    expect(display.text).toContain('[x_i')
    expect(display.text).toContain('**partial')

    const escaped = drawn('text \\\\[not **bold', true, true)
    expect(escaped.types).not.toContain('strong')
    expect(escaped.text).toContain('[not')
    expect(escaped.text).toContain('**bold')
  })

  it('never drops text from a settled reply', () => {
    expect(drawn('Intro\n\n| File | Change |', false).text).toContain('| File | Change |')
    expect(
      drawn('Done:\n\n- one\n-', false).types.filter((type) => type === 'listItem')
    ).toHaveLength(2)
  })
})
