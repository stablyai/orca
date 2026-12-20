import { describe, expect, it } from 'vitest'
import {
  rewrapMarkdownParagraphAt,
  rewrapMarkdownParagraphsInRange
} from './markdown-paragraph-rewrap'

function rewrap(source: string, lineIndex: number, column = 40): string {
  const lines = source.split('\n')
  const edit = rewrapMarkdownParagraphAt(lines, lineIndex, column)
  if (!edit) {
    return source
  }
  lines.splice(edit.startLine, edit.endLine - edit.startLine + 1, ...edit.lines)
  return lines.join('\n')
}

describe('markdown paragraph rewrap', () => {
  it('refills only the paragraph under the cursor', () => {
    const source = [
      '# Title',
      '',
      'A short first line',
      'followed by a much longer second line that runs well past the column',
      'and a third.',
      '',
      'Another paragraph that is also far too long to fit inside the column.'
    ].join('\n')
    expect(rewrap(source, 3)).toBe(
      [
        '# Title',
        '',
        'A short first line followed by a much',
        'longer second line that runs well past',
        'the column and a third.',
        '',
        'Another paragraph that is also far too long to fit inside the column.'
      ].join('\n')
    )
  })

  it('keeps quote markers and list indentation on every line', () => {
    expect(
      rewrap('> quoted text that keeps going well past the forty column mark\n> and on', 0)
    ).toBe('> quoted text that keeps going well past\n> the forty column mark and on')
    expect(rewrap('- [ ] a task whose text is long enough to need a second line\n- next', 0)).toBe(
      '- [ ] a task whose text is long enough\n  to need a second line\n- next'
    )
    expect(
      rewrap(
        '1. first item\n   continued on a line that is long enough to wrap again\n2. second',
        1
      )
    ).toBe('1. first item continued on a line that\n   is long enough to wrap again\n2. second')
  })

  it('keeps forced line breaks where they are', () => {
    expect(
      rewrap('line one  \nline two is long enough that it has to be wrapped once\\\nline three', 1)
    ).toBe('line one  \nline two is long enough that it has to\nbe wrapped once\\\nline three')
  })

  it('never starts a line with a word that would open a block', () => {
    const wrapped = rewrap(
      'the total for the whole year came to - 5 and then item 1. was # 1 > 2 there',
      0,
      38
    )
    for (const line of wrapped.split('\n')) {
      expect(line).not.toMatch(/^(?:[-+*] |\d+[.)] |#{1,6} |>)/)
    }
    expect(wrapped.replaceAll('\n', ' ')).toBe(
      'the total for the whole year came to - 5 and then item 1. was # 1 > 2 there'
    )
  })

  it('leaves code, tables, headings and front matter alone', () => {
    const fenced = '```\nconst value = "a line of code that is longer than the column allows"\n```'
    expect(rewrap(fenced, 1)).toBe(fenced)
    const table =
      '| a | b |\n| - | - |\n| a cell that is definitely longer than forty columns | x |'
    expect(rewrap(table, 2)).toBe(table)
    const heading = '## A heading that is quite a bit longer than the forty column limit'
    expect(rewrap(heading, 0)).toBe(heading)
    const setext = 'A setext heading that is longer than the forty column limit\n==='
    expect(rewrap(setext, 0)).toBe(setext)
    const frontMatter =
      '---\ntitle: a front matter value that is longer than the forty column limit\n---\n\ntext'
    expect(rewrap(frontMatter, 1)).toBe(frontMatter)
    const indented = 'text\n\n    indented code that is longer than the forty column limit here'
    expect(rewrap(indented, 2)).toBe(indented)
    const bareTable =
      'name | a note that is longer than forty columns\n--- | ---\nrow | another long note that is longer than forty columns'
    expect(rewrap(bareTable, 0)).toBe(bareTable)
    expect(rewrap(bareTable, 2)).toBe(bareTable)
    const math = '$$\na = b + c + d + e + f + g + h + i + j + k + l + m + n\n$$'
    expect(rewrap(math, 1)).toBe(math)
    const html = '<pre>\nkeep   this   spacing   exactly   as   it   was   written   here\n</pre>'
    expect(rewrap(html, 1)).toBe(html)
  })

  it('does not leave a backslash at the end of a wrapped line', () => {
    const wrapped = rewrap(
      'the drive is mounted at the path C:\\ and that is where it stays',
      0,
      36
    )
    expect(wrapped).toBe('the drive is mounted at the path C:\\ and\nthat is where it stays')
  })

  it('returns nothing when the paragraph already fits', () => {
    expect(rewrapMarkdownParagraphAt(['already short', 'and wrapped'], 0, 13)).toBeNull()
    expect(rewrapMarkdownParagraphAt(['', 'text'], 0, 40)).toBeNull()
  })

  it('rewraps every paragraph in a range, last first', () => {
    const lines = ['one two three four five six', '', 'seven eight nine ten eleven twelve']
    const edits = rewrapMarkdownParagraphsInRange(lines, 0, 2, 14)
    expect(edits.map((edit) => edit.startLine)).toEqual([2, 0])
    expect(edits[1].lines).toEqual(['one two three', 'four five six'])
  })
})
