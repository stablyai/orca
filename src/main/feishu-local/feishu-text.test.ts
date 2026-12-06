import { expect, it } from 'vitest'
import { cleanFeishuText } from './feishu-text'

it('strips ANSI escapes, control characters and bidi overrides from inbound text', () => {
  expect(cleanFeishuText('\u001b[31mred\u001b[0m')).toBe('red')
  expect(cleanFeishuText('a\r\nb\rc\td\u0007e\u0085f')).toBe('a\nb\nc\tdef')
  expect(cleanFeishuText('a\u202eb\u202cc\u2066d\u2069e')).toBe('abcde')
})

it('keeps newlines, tabs and non-control format characters', () => {
  expect(cleanFeishuText('line\nnext\ttab')).toBe('line\nnext\ttab')
  expect(cleanFeishuText('a\u200db\u00adc')).toBe('a\u200db\u00adc')
})
