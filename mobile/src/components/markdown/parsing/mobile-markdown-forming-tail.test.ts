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

  it('closes forming emphasis around chat math without changing the math', () => {
    const cases: [source: string, bold: boolean, text: string][] = [
      [String.raw`Earlier \(x\) **partial`, true, 'Earlier \nx\n \npartial\n'],
      ['Earlier `\\(foo` **partial', true, 'Earlier \n\\(foo\n \npartial\n'],
      // remend alone drops the `[`, reads `<k` as a tag and escapes the `~` of these.
      [
        '**If \\(n<k\\):** then \\(k>n\\) and **partial',
        true,
        'If \nn<k\n:\n then \nk>n\n and \npartial\n'
      ],
      [String.raw`\([0, 1)\) **partial`, true, '[0, 1)\n \npartial\n'],
      [
        'Write `\\(a[0\\)` for \\(a[0\\): **partial',
        true,
        'Write \n\\(a[0\\)\n for \na[0\n: \npartial\n'
      ],
      ['| A |\n| --- |\n| \\(a \\| [0\\) **partial', true, 'A\na | [0\n \npartial\n'],
      ['> $a$ and $$x\n> [0$$ **partial', true, 'a\n and \nx\n[0\n \npartial\n'],
      ['- $$\n  [0\n  $$\n- **partial', true, '[0\npartial\n'],
      ['$20~25$ **partial', true, '20~25\n \npartial\n'],
      ['$x$ **partial*', true, 'x\n \npartial\n'],
      ['**If a<b:** b>a \\(x\\) **partial', true, 'If a<b:\n b>a \nx\n \npartial\n'],
      ['**See [a](src/$x/$', true, 'See a\n'],
      ['Costs $5 and **partial', true, 'Costs $5 and \npartial\n'],
      ['1. If i<n, \\(a\\) **b**\n2. ', true, 'If i<n, \na\n \nb\n'],
      ['**Call `on[x](y) \\(a', true, 'Call \non[x](y) \\(a\n'],
      ['[^1]: $$x$$\n\nText[^1] **partial', true, 'Text\n \npartial\nx\n'],
      // A formula still arriving stays as typed; bold opened before it does not turn raw again.
      [String.raw`**Cost \(x_i`, true, 'Cost\n (x_i\n'],
      [String.raw`Earlier \(x_i **partial`, false, 'Earlier (x_i **partial\n'],
      [String.raw`Earlier \[x_i **partial`, false, 'Earlier [x_i **partial\n'],
      [String.raw`\(x \\) **partial`, false, '(x \\) **partial\n'],
      ['Use `\\(foo', false, 'Use \n\\(foo\n']
    ]
    for (const [source, bold, text] of cases) {
      const tail = drawn(source, true, true)
      expect([source, tail.types.includes('strong'), tail.text]).toEqual([source, bold, text])
    }
  })

  it('never drops text from a settled reply', () => {
    expect(drawn('Intro\n\n| File | Change |', false).text).toContain('| File | Change |')
    expect(
      drawn('Done:\n\n- one\n-', false).types.filter((type) => type === 'listItem')
    ).toHaveLength(2)
  })
})
