import { expect, it } from 'vitest'
import { mobileAgentMessageSheetText } from './mobile-agent-message-sheet-text'

it('drops the header title and JSON results, and keeps every other code block', () => {
  const report = [
    '**3 largest files under src/shared**',
    '',
    'The largest is `src/shared/a.webp`.',
    '',
    '```json',
    '{"taskId":"task_a49320b84601","dispatch":"d1"}',
    '```',
    '',
    '```sh',
    'find src/shared -type f',
    '```',
    '',
    '```',
    '{ not json',
    '```'
  ].join('\n')
  expect(mobileAgentMessageSheetText(report, '3 largest files under src/shared')).toBe(
    [
      'The largest is `src/shared/a.webp`.',
      '',
      '```sh',
      'find src/shared -type f',
      '```',
      '',
      '```',
      '{ not json',
      '```'
    ].join('\n')
  )
})

it('keeps a block whose inner fence is shorter than its own', () => {
  const nested = ['````md', '```json', '{"a":1}', '```', '````'].join('\n')
  expect(mobileAgentMessageSheetText(nested, null)).toBe(nested)
})

it('leaves blank lines inside a kept block as written', () => {
  const code = ['```py', 's = """a', '', '', 'b"""', '```'].join('\n')
  expect(mobileAgentMessageSheetText(code, null)).toBe(code)
})
