import { describe, expect, it } from 'vitest'
import {
  headingLevelAt,
  markdownFormatEdit,
  markdownTableInsert,
  type MarkdownFormatEdit
} from './native-chat-markdown-format'

function applyEdit(text: string, edit: MarkdownFormatEdit): string {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

describe('markdown formatting round trips', () => {
  it('unwraps bold on the second toggle of the same selection', () => {
    const first = markdownFormatEdit('say hi', 4, 6, 'bold')
    const wrapped = applyEdit('say hi', first)
    expect(wrapped).toBe('say **hi**')
    const second = markdownFormatEdit(wrapped, first.selectionStart, first.selectionEnd, 'bold')
    expect(applyEdit(wrapped, second)).toBe('say hi')
  })

  it('does not read a single star inside a bold run as italic', () => {
    const edit = markdownFormatEdit('**hi**', 2, 4, 'italic')
    expect(applyEdit('**hi**', edit)).toBe('***hi***')
  })

  it('removes a numbered list when the same lines are toggled again', () => {
    const first = markdownFormatEdit('a\nb', 0, 3, 'numberedList')
    const numbered = applyEdit('a\nb', first)
    expect(numbered).toBe('1. a\n2. b')
    const second = markdownFormatEdit(
      numbered,
      first.selectionStart,
      first.selectionEnd,
      'numberedList'
    )
    expect(applyEdit(numbered, second)).toBe('a\nb')
  })

  it('sets a heading and removes it when the same level is applied again', () => {
    const first = markdownFormatEdit('hello', 0, 5, 'heading1')
    const headed = applyEdit('hello', first)
    expect(headed).toBe('# hello')
    const second = markdownFormatEdit(headed, first.selectionStart, first.selectionEnd, 'heading1')
    expect(applyEdit(headed, second)).toBe('hello')
  })

  it('switches a heading level to a paragraph', () => {
    const edit = markdownFormatEdit('## hello', 3, 8, 'paragraph')
    expect(applyEdit('## hello', edit)).toBe('hello')
  })

  it('numbers each nesting level from 1, and a level that returns carries on', () => {
    const text = 'a\n  b\n    c\n  d\ne\n  f'
    const edit = markdownFormatEdit(text, 0, text.length, 'numberedList')
    expect(applyEdit(text, edit)).toBe('1. a\n   1. b\n      1. c\n   2. d\n2. e\n   1. f')
  })

  it('keeps nested items nested when the marker gets wider or narrower', () => {
    const list = '- a\n  - b\n- c'
    const run = (text: string, end: number, command: 'numberedList' | 'bulletList') =>
      applyEdit(text, markdownFormatEdit(text, 0, end, command))
    expect(run(list, list.length, 'numberedList')).toBe('1. a\n   1. b\n2. c')
    expect(run('1. a\n   1. b', 12, 'bulletList')).toBe('- a\n  - b')
    expect(run(list, 3, 'numberedList')).toBe('1. a\n   - b\n- c')
  })

  it('keeps the characters a command must not read as its own', () => {
    const run = (text: string, command: 'clearFormatting' | 'italic' | 'inlineCode' | 'bold') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('`a*b*c` and **d** 2 * 3 * 4', 'clearFormatting')).toBe('a\\*b\\*c and d 2 * 3 * 4')
    expect(run('**hi**', 'italic')).toBe('***hi***')
    expect(run('a`b', 'inlineCode')).toBe('``a`b``')
    expect(run('foo\n\n- bar', 'bold')).toBe('**foo**\n\n- **bar**')
  })

  it('leaves the blocks and cells around a table alone', () => {
    const headed = '| a | b |\n| --- | --- |\n# keep | this'
    expect(applyEdit(headed, markdownFormatEdit(headed, 2, 2, 'tableDelete'))).toBe('# keep | this')
    const short = '| a | b |\n| --- | --- |\n| x |'
    expect(applyEdit(short, markdownFormatEdit(short, 6, 6, 'tableDeleteColumn'))).toBe(
      '| a |\n| --- |\n| x |'
    )
    expect(applyEdit('tail', markdownTableInsert('tail', 0, 0, 1, 1))).toBe(
      '| Column 1 |\n| --- |\n\ntail'
    )
  })

  it('takes a table to be what the markdown parser takes it to be', () => {
    const run = (text: string, command: 'tableDelete' | 'tableInsertColumnRight') =>
      applyEdit(text, markdownFormatEdit(text, text.indexOf('a'), text.indexOf('a'), command))
    expect(run('| a |\n| --- |\n<div>keep | this</div>', 'tableDelete')).toBe(
      '<div>keep | this</div>'
    )
    expect(run('| a |\n| --- |\nrow', 'tableDelete')).toBe('')
    expect(run('| a | b |\n| --- |\n| x |', 'tableDelete')).toBe('| a | b |\n| --- |\n| x |')
    expect(run('- item\n\n  | a |\n  | --- |\n  | x |', 'tableInsertColumnRight')).toBe(
      '- item\n\n  | a |  |\n  | --- | --- |\n  | x |  |'
    )
  })

  it('clears only what the parser reads as formatting', () => {
    const clear = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, 'clearFormatting'))
    const fenced = '```\nconst s = "**secret**";\n```'
    expect(clear(fenced)).toBe(fenced)
    expect(clear('\\*literal\\* and **bold**')).toBe('\\*literal\\* and bold')
    expect(clear('[x](https://example.com/a(b)c) ***both***')).toBe('x both')
  })

  it('styles and fences a selection so that it still parses', () => {
    const run = (text: string, command: 'bold' | 'codeBlock') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('hello ', 'bold')).toBe('**hello** ')
    expect(run('a\n```\nb', 'codeBlock')).toBe('````\na\n```\nb\n````')
  })

  it('keeps escaped stars, a following list item and code that looks like markdown', () => {
    const italic = markdownFormatEdit('\\*hi*', 2, 4, 'italic')
    expect(applyEdit('\\*hi*', italic)).toBe('\\**hi**')
    const list = '- | a |\n  | --- |\n- keep'
    expect(applyEdit(list, markdownFormatEdit(list, 4, 4, 'tableDelete'))).toBe('- \n- keep')
    const clear = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, 'clearFormatting'))
    expect(clear('`---`')).toBe('\\-\\-\\-')
    expect(clear('`&copy;`')).toBe('\\&copy\\;')
    expect(clear('see `https://example.com`')).toBe('see https://example.com')
  })

  it('reads escapes, tabs and brackets the way markdown does', () => {
    const run = (
      text: string,
      command: 'italic' | 'clearFormatting' | 'numberedList' | 'link',
      from = 0,
      to = text.length
    ) => applyEdit(text, markdownFormatEdit(text, from, to, command))
    expect(run('*hi\\*', 'italic', 1, 4)).toBe('**hi\\**')
    // Shows as `a\|b`: the backslash and the pipe are each escaped.
    expect(run('`a\\|b`', 'clearFormatting')).toBe('a\\\\\\|b')
    expect(run('**# heading** and __1. one__', 'clearFormatting')).toBe('\\# heading and 1. one')
    expect(run('> **1. one**', 'clearFormatting')).toBe('> 1\\. one')
    expect(run('- a\n\t- b\n    - c', 'numberedList')).toBe('1. a\n     1. b\n     2. c')
    expect(run('a]b [c]', 'link')).toBe('[a\\]b [c]](https://)')
  })

  it('does not drop characters that are code or that end a link label', () => {
    const code = '`**alpha**`'
    expect(applyEdit(code, markdownFormatEdit(code, 3, 8, 'bold'))).toBe(code)
    const spanned = '`**alpha**\n**beta**`'
    expect(applyEdit(spanned, markdownFormatEdit(spanned, 1, 19, 'bold'))).toBe(spanned)
    const open = '~~~\n**alpha**'
    expect(applyEdit(open, markdownFormatEdit(open, 4, open.length, 'bold'))).toBe(open)
    const mixed = 'hello\n~~~\n**alpha**\n~~~'
    expect(applyEdit(mixed, markdownFormatEdit(mixed, 0, mixed.length, 'bold'))).toBe(
      '**hello**\n~~~\n**alpha**\n~~~'
    )
    expect(applyEdit('hello\\', markdownFormatEdit('hello\\', 0, 6, 'link'))).toBe(
      '[hello\\\\](https://)'
    )
  })

  it('styles the prose beside a code span and leaves the code as it is', () => {
    const bold = (text: string, from: number, to: number) =>
      applyEdit(text, markdownFormatEdit(text, from, to, 'bold'))
    expect(bold('`alpha` and `beta`', 1, 17)).toBe('`alpha` **and** `beta`')
    expect(bold('`alpha\nbeta` after\nlast', 13, 23)).toBe('`alpha\nbeta` **after**\n**last**')
  })

  it('carries a list on from the numbered item above at the same level', () => {
    const below = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, text.length, text.length, 'numberedList'))
    expect(below('5. a\nb')).toBe('5. a\n6. b')
    expect(below('5. a\n   1. x\n\nb')).toBe('5. a\n   1. x\n\n6. b')
    expect(below('5. a\n   b')).toBe('5. a\n   1. b')
    expect(below('5. a\ntext\nb')).toBe('5. a\ntext\n1. b')
  })

  it('switches between bullets and a task list, and toggles each off', () => {
    const run = (text: string, command: 'bulletList' | 'taskList') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('a', 'taskList')).toBe('- [ ] a')
    expect(run('- a', 'taskList')).toBe('- [ ] a')
    expect(run('- [x] a', 'taskList')).toBe('a')
    expect(run('- [x] a', 'bulletList')).toBe('- a')
  })

  it('inserts a table of the chosen size with its first header cell selected', () => {
    const edit = markdownTableInsert('abc', 3, 3, 3, 3)
    const text = applyEdit('abc', edit)
    expect(text).toBe(
      'abc\n\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n'
    )
    expect(text.slice(edit.selectionStart, edit.selectionEnd)).toBe('Column 1')
    expect(applyEdit('', markdownTableInsert('', 0, 0, 1, 1))).toBe('| Column 1 |\n| --- |\n')
  })

  it('reports a heading level only when every selected line has it', () => {
    expect(headingLevelAt('## a\n## b', 0, 9)).toBe(2)
    expect(headingLevelAt('a', 0, 0)).toBe(0)
    expect(headingLevelAt('## a\nb', 0, 6)).toBeNull()
  })

  it('inserts a column after the caret cell in every row', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const edit = markdownFormatEdit(table, 6, 6, 'tableInsertColumnRight')
    expect(applyEdit(table, edit)).toBe('| a | b |  |\n| --- | --- | --- |\n| 1 | 2 |  |')
  })

  it('inserts a column before the caret cell', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const edit = markdownFormatEdit(table, 2, 2, 'tableInsertColumnLeft')
    expect(applyEdit(table, edit)).toBe('|  | a | b |\n| --- | --- | --- |\n|  | 1 | 2 |')
  })

  it('inserts a row above a body row, but not above the header', () => {
    const table = '| a |\n| --- |\n| 1 |\n| 2 |'
    expect(applyEdit(table, markdownFormatEdit(table, 15, 15, 'tableInsertRowAbove'))).toBe(
      '| a |\n| --- |\n|  |\n| 1 |\n| 2 |'
    )
    expect(applyEdit(table, markdownFormatEdit(table, 2, 2, 'tableInsertRowAbove'))).toBe(table)
  })

  it('deletes the body row holding the caret', () => {
    const table = '| a |\n| --- |\n| 1 |\n| 2 |'
    const edit = markdownFormatEdit(table, 15, 15, 'tableDeleteRow')
    expect(applyEdit(table, edit)).toBe('| a |\n| --- |\n| 2 |')
  })

  it('deletes the whole table with its line', () => {
    const text = 'x\n| a |\n| --- |\n| 1 |\n\ny'
    const edit = markdownFormatEdit(text, 4, 4, 'tableDelete')
    expect(applyEdit(text, edit)).toBe('x\n\ny')
  })

  it('leaves the header row in place when asked to delete it', () => {
    const table = '| a |\n| --- |\n| 1 |'
    const edit = markdownFormatEdit(table, 2, 2, 'tableDeleteRow')
    expect(applyEdit(table, edit)).toBe(table)
  })
})
