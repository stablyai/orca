import { describe, expect, it } from 'vitest'
import { googleCallbackQuery } from './google-sign-in-return'

const expected = {
  state: 'made-up-state',
  redirectUri: 'http://127.0.0.1:41234/google/callback',
  expiresAt: 0
}
const QUERY = '?code=made-up-code&state=made-up-state'

describe('a pasted Google return address', () => {
  it.each([
    `http://127.0.0.1:41234/google/callback${QUERY}`,
    ` 127.0.0.1:41234/google/callback${QUERY} `
  ])('takes %j', (pasted) => {
    expect(googleCallbackQuery(pasted, expected)).toBe(QUERY)
  })

  it.each([
    `localhost:41234/google/callback${QUERY}`,
    `127.0.0.1:41235/google/callback${QUERY}`,
    `127.0.0.1:41234/other${QUERY}`,
    `127.0.0.1:41234/google/callback?code=made-up-code&state=other`,
    `127.0.0.1:41234/google/callback?code=made-up-code`,
    `user@127.0.0.1:41234/google/callback${QUERY}`,
    '127.0.0.1:41234:text',
    `127.0.0.1:41234@evil.example/google/callback${QUERY}`,
    `127.0.0.1:41234/google/callback${QUERY}#part`,
    `127.0.0.1:41234/google/callback${QUERY}&code=again`,
    `//127.0.0.1:41234/google/callback${QUERY}`,
    `ftp://127.0.0.1:41234/google/callback${QUERY}`
  ])('refuses %j', (pasted) => {
    expect(() => googleCallbackQuery(pasted, expected)).toThrow('Google sign-in')
  })
})
