import { describe, expect, it } from 'vitest'
import { markdownFormatEdit, type MarkdownFormatEdit } from './native-chat-markdown-format'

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
    const text = 'x\n| a |\n| --- |\n| 1 |\ny'
    const edit = markdownFormatEdit(text, 4, 4, 'tableDelete')
    expect(applyEdit(text, edit)).toBe('x\ny')
  })

  it('leaves the header row in place when asked to delete it', () => {
    const table = '| a |\n| --- |\n| 1 |'
    const edit = markdownFormatEdit(table, 2, 2, 'tableDeleteRow')
    expect(applyEdit(table, edit)).toBe(table)
  })
})
