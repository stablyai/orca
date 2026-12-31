import { describe, expect, it } from 'vitest'
import { googleCallbackQuery } from './google-sign-in-return'

const expected = {
  state: 'made-up-state',
  redirectUri: 'http://127.0.0.1:41234/google/callback',
  expiresAt: 0
}
const QUERY = '?code=made-up-code&state=made-up-state'

describe('a pasted Google return address', () => {
  it('is taken without http://', () => {
    expect(googleCallbackQuery(`127.0.0.1:41234/google/callback${QUERY}`, expected)).toBe(QUERY)
  })

  it.each([
    `127.0.0.1:41235/google/callback${QUERY}`,
    `127.0.0.1:41234@evil.example/google/callback${QUERY}`,
    `127.0.0.1:41234/google/callback?code=made-up-code&state=other`
  ])('refuses %j', (pasted) => {
    expect(() => googleCallbackQuery(pasted, expected)).toThrow('Google sign-in')
  })
})
