import { expect, it } from 'vitest'
import { normalizeMiniMaxCookieHeader } from './minimax-request-context'

it('normalizes quoted storage-export cookies with equals signs exactly once', () => {
  expect(normalizeMiniMaxCookieHeader('Cookie: example!="one=two"; _token:"abc=="')).toBe(
    'example!="one=two"; _token=abc=='
  )
})
