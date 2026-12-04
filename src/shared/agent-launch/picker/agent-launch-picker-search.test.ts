import { expect, it } from 'vitest'
import { agentPickerSearchPattern } from './agent-launch-picker-search'

const matched = (label: string, query: string) =>
  [...label.matchAll(agentPickerSearchPattern(query) ?? /$^/g)].map((match) => match[0])

it('highlights the words search matched, however the query is punctuated', () => {
  expect(matched('Opus 5.5', 'opus-5.5')).toEqual(['Opus', '5.5'])
  expect(matched('GPT-6.2-Sol', 'gpt 6.2')).toEqual(['GPT', '6.2'])
  expect(matched('Claude (a+b)', 'a+b')).toEqual(['a+b'])
  expect(agentPickerSearchPattern('  - ')).toBeNull()
})

it('highlights a folded effort in both of its spellings', () => {
  expect(matched('GPT-5.5 · Extra high', 'gpt-5.5 extra high')).toEqual([
    'GPT',
    '5.5',
    'Extra',
    'high'
  ])
  expect(matched('GPT-5.5 · XHigh', 'gpt-5.5 extra high')).toEqual(['GPT', '5.5', 'XHigh'])
})
