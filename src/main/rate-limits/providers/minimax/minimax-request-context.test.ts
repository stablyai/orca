import { describe, expect, it } from 'vitest'
import { redactMiniMaxSecret } from './minimax-request-context'

const BEARER_JWT = ['eyJhbGciOiJIUzI1NiJ9', 'minimaxPayload', 'sig12345'].join('.')
const SK_API_KEY = ['sk', 'api', '1234567890abcdef12345678'].join('-')
const SK_CP_KEY = ['sk', 'cp', 'abcdef1234567890abcdef12'].join('-')

describe('redactMiniMaxSecret', () => {
  it('redacts Bearer tokens, MiniMax sk-api/sk-cp keys, and exact API keys', () => {
    expect(redactMiniMaxSecret(`HTTP 401 Authorization: Bearer ${BEARER_JWT}`)).toBe(
      'HTTP 401 Authorization: Bearer [REDACTED]'
    )
    expect(
      redactMiniMaxSecret(`{"authorization": "Bearer ${BEARER_JWT}", "status": 401}`)
    ).toBe('{"authorization": "Bearer [REDACTED]", "status": 401}')
    expect(redactMiniMaxSecret(`Invalid credential ${SK_API_KEY}`)).toBe(
      'Invalid credential [REDACTED]'
    )
    expect(redactMiniMaxSecret(`Coding plan rejected ${SK_CP_KEY}`)).toBe(
      'Coding plan rejected [REDACTED]'
    )
    const customKey = 'custom-minimax-key-987654321'
    expect(redactMiniMaxSecret(`Upstream echoed ${customKey} in error`, customKey)).toBe(
      'Upstream echoed [REDACTED] in error'
    )
  })

  it('redacts Cookie headers and unquoted or JSON-quoted sensitive cookie fields', () => {
    expect(redactMiniMaxSecret('Cookie: _token=abc; foo=bar')).toBe('Cookie: [REDACTED]')
    expect(redactMiniMaxSecret('_token : "secret-cookie-val"')).toBe('_token:[REDACTED]')
    expect(redactMiniMaxSecret('{"_token": "secret-cookie-val"}')).toBe('{_token:[REDACTED]}')
  })
})
