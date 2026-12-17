import { describe, expect, it } from 'vitest'
import { pastedTableMarkdown } from './native-chat-pasted-table'

describe('pastedTableMarkdown', () => {
  it('turns an Excel copy with a quoted multiline cell and empty cells into a Markdown table', () => {
    const tsv =
      '과제\t주요 내용\t일정\t기타\r\n정기 PM\t"- 정기 PM 수행\n- 점검 주기 ""월 1회"""\t\t\r\n'
    expect(pastedTableMarkdown(tsv)).toBe(
      [
        '| 과제 | 주요 내용 | 일정 | 기타 |',
        '| --- | --- | --- | --- |',
        '| 정기 PM | - 정기 PM 수행<br>- 점검 주기 "월 1회" |  |  |'
      ].join('\n')
    )
  })

  it('escapes pipes', () => {
    expect(pastedTableMarkdown('a\tb\nx|y\tz')).toBe('| a | b |\n| --- | --- |\n| x\\|y | z |')
  })

  it.each(['plain text', 'one\trow', 'a\tb\nc', 'a\nb\tc'])('leaves %j alone', (text) => {
    expect(pastedTableMarkdown(text)).toBeNull()
  })
})
