import { describe, expect, it } from 'vitest'
import { pastedTableMarkdown } from './native-chat-pasted-table'

const TABLE_HTML = '<TABLE><tr><td>x</td></tr></TABLE>'

describe('pastedTableMarkdown', () => {
  it('turns an Excel copy with a quoted multiline cell and empty cells into a Markdown table', () => {
    const tsv = 'Task\tDetails\tDue\tNotes\r\nReview\t"- Scope\n- Cadence ""monthly"""\t\t\r\n'
    expect(pastedTableMarkdown(tsv, TABLE_HTML, 1000)).toBe(
      [
        '| Task | Details | Due | Notes |',
        '| --- | --- | --- | --- |',
        '| Review | - Scope<br>- Cadence "monthly" |  |  |'
      ].join('\n')
    )
  })

  it('escapes pipes', () => {
    expect(pastedTableMarkdown('a\tb\nx|y\tz', TABLE_HTML, 1000)).toBe(
      '| a | b |\n| --- | --- |\n| x\\|y | z |'
    )
  })

  it('escapes a backslash before a pipe so the pipe stays escaped, and leaves other backslashes', () => {
    expect(pastedTableMarkdown('a\tb\nx\\|y\tC:\\foo', TABLE_HTML, 1000)).toBe(
      '| a | b |\n| --- | --- |\n| x\\\\\\|y | C:\\foo |'
    )
  })

  it('doubles a backslash before a cell line break so it does not escape the <br>', () => {
    expect(pastedTableMarkdown('a\tb\n"x\\\r\ny\\\nz"\tw', TABLE_HTML, 1000)).toBe(
      '| a | b |\n| --- | --- |\n| x\\\\<br>y\\\\<br>z | w |'
    )
  })

  it('handles a long backslash run without a pipe in linear time', () => {
    const run = '\\'.repeat(100_000)
    const start = performance.now()
    expect(pastedTableMarkdown(`a\tb\n${run}\tz`, TABLE_HTML, 1_000_000)).toBe(
      `| a | b |\n| --- | --- |\n| ${run} | z |`
    )
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it.each(['plain text', 'one\trow', 'a\tb\nc', 'a\nb\tc'])('leaves %j alone', (text) => {
    expect(pastedTableMarkdown(text, TABLE_HTML, 1000)).toBeNull()
  })

  it('leaves tab-indented code alone without an HTML table', () => {
    expect(pastedTableMarkdown('\tfoo()\n\tbar()', undefined, 1000)).toBeNull()
    expect(pastedTableMarkdown('a\tb\nc\td', '<p>a</p>', 1000)).toBeNull()
  })

  it('returns null when the Markdown would exceed maxBytes or the text is too large to parse', () => {
    expect(pastedTableMarkdown('a\tb\nc\td', TABLE_HTML, 20)).toBeNull()
    const huge = `a\tb\n${'c'.repeat(300_000)}\td`
    expect(pastedTableMarkdown(huge, TABLE_HTML, 10 ** 9)).toBeNull()
  })
})
