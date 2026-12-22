import { expect, it } from 'vitest'
import { parseCodebuddyTurnUsage } from './codebuddy-turn-usage'

const line = (rawUsage: unknown, role = 'assistant') =>
  JSON.stringify({ type: 'message', role, providerData: { rawUsage } })

it('reads the last assistant rawUsage, ignoring user lines and bad JSON', () => {
  const text = [
    line({ credit: 1, prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, 'user'),
    '{not json',
    line({ credit: 0, prompt_tokens: 32670, completion_tokens: 124, total_tokens: 32794, original_credit: 0.6, quota: { percent: 48 } }),
    line({ credit: 2, prompt_tokens: 5, completion_tokens: 1 })
  ].join('\n')
  expect(parseCodebuddyTurnUsage(text)).toEqual({
    credit: 2, promptTokens: 5, completionTokens: 1, totalTokens: 6
  })
})

it('returns undefined when no assistant rawUsage is present', () => {
  expect(parseCodebuddyTurnUsage('')).toBeUndefined()
  expect(parseCodebuddyTurnUsage(line({ prompt_tokens: 1 }))).toBeUndefined()
})

it('ignores an earlier assistant message when the last one has no usage', () => {
  const text = [
    line({ credit: 1, prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'final' })
  ].join('\n')
  expect(parseCodebuddyTurnUsage(text)).toBeUndefined()
})

it('rejects negative token counts and keeps zero counts valid', () => {
  expect(
    parseCodebuddyTurnUsage(
      line({ credit: 1, prompt_tokens: -1, completion_tokens: 2, total_tokens: 1 })
    )
  ).toBeUndefined()
  expect(
    parseCodebuddyTurnUsage(
      line({ credit: 1, prompt_tokens: 5, completion_tokens: 2, total_tokens: -1 })
    )
  ).toBeUndefined()
  const zero = line({ credit: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 })
  expect(parseCodebuddyTurnUsage(zero)).toEqual({
    credit: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0
  })
})
