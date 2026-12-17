import { describe, expect, it } from 'vitest'
import { pastedTableMarkdown } from './native-chat-pasted-table'

const TABLE_HTML = '<TABLE><tr><td>x</td></tr></TABLE>'

describe('pastedTableMarkdown', () => {
  it('turns an Excel copy with a quoted multiline cell and empty cells into a Markdown table', () => {
    const tsv = 'Task\tDetails\tDue\tNotes\r\nReview\t"- Scope\n- Cadence ""monthly"""\t\t\r\n'
    expect(pastedTableMarkdown(tsv, TABLE_HTML)).toBe(
      [
        '| Task | Details | Due | Notes |',
        '| --- | --- | --- | --- |',
        '| Review | - Scope<br>- Cadence "monthly" |  |  |'
      ].join('\n')
    )
  })

  it('escapes pipes', () => {
    expect(pastedTableMarkdown('a\tb\nx|y\tz', TABLE_HTML)).toBe(
      '| a | b |\n| --- | --- |\n| x\\|y | z |'
    )
  })

  it.each(['plain text', 'one\trow', 'a\tb\nc', 'a\nb\tc'])('leaves %j alone', (text) => {
    expect(pastedTableMarkdown(text, TABLE_HTML)).toBeNull()
  })

  it('leaves tab-indented code alone without an HTML table', () => {
    expect(pastedTableMarkdown('\tfoo()\n\tbar()', undefined)).toBeNull()
    expect(pastedTableMarkdown('a\tb\nc\td', '<p>a</p>')).toBeNull()
  })
})
