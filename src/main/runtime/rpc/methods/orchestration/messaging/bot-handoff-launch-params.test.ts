import { expect, test } from 'vitest'
import { SendParams } from './send-params'

const handoff = { to: 'bot:docs', type: 'handoff', chat: 'new', subject: 'Review' }

test('preserves explicit launch preferences on the RPC wire', () => {
  expect(SendParams.parse({ ...handoff, model: 'sonnet', effort: 'high' })).toMatchObject({
    model: 'sonnet',
    effort: 'high'
  })
})

test.each([
  { model: undefined, effort: 'high' },
  { model: '' },
  { model: 'sonnet', effort: ' ' },
  { model: 'sonnet', on: '' },
  { model: 'sonnet', item: '' },
  { model: 'sonnet', onClient: 'desktop' },
  { model: 'sonnet', chat: undefined },
  { model: 'sonnet', chat: 'existing' },
  { model: 'sonnet', type: 'question' },
  { model: 'sonnet', to: 'run:mine' }
])('refuses a wire request that might drop an explicit option: %j', (params) => {
  expect(SendParams.safeParse({ ...handoff, ...params }).success).toBe(false)
})
