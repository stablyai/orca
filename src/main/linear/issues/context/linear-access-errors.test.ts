import { describe, expect, it } from 'vitest'
import { sanitizeLinearErrorMessage, toLinearAccessError } from './linear-access-errors'

const LINEAR_API_KEY = ['lin', 'api', '0123456789abcdef0123456789'].join('_')
const LINEAR_OAUTH_TOKEN = ['lin', 'oauth', 'abcdef0123456789abcdef0123'].join('_')
const BEARER_TOKEN = ['eyJhbGciOiJIUzI1NiJ9', 'payload', 'signature'].join('.')

describe('sanitizeLinearErrorMessage', () => {
  it('redacts raw Linear API keys in Authorization headers and standalone messages', () => {
    expect(sanitizeLinearErrorMessage(`Request failed: Authorization: ${LINEAR_API_KEY}`)).toBe(
      'Request failed: Authorization: [REDACTED]'
    )
    expect(sanitizeLinearErrorMessage(`Authentication failed for ${LINEAR_API_KEY}`)).toBe(
      'Authentication failed for [REDACTED]'
    )
    expect(sanitizeLinearErrorMessage(`Expired OAuth credential ${LINEAR_OAUTH_TOKEN}`)).toBe(
      'Expired OAuth credential [REDACTED]'
    )
  })

  it('redacts JSON-quoted headers, Bearer authorization, api_key, and token fields', () => {
    expect(
      sanitizeLinearErrorMessage(`{"headers": {"Authorization": "${LINEAR_API_KEY}"}}`)
    ).toBe('{"headers": [REDACTED]}')
    expect(
      sanitizeLinearErrorMessage(`{"authorization": "Bearer ${BEARER_TOKEN}", "status": 401}`)
    ).toBe('{"authorization": "Bearer [REDACTED]", "status": 401}')
    expect(
      sanitizeLinearErrorMessage('{"api_key": "secret-key-val", "token": "secret-tok-val"}')
    ).toBe('{"api_key": "[REDACTED]", "token": "[REDACTED]"}')
  })

  it('preserves existing unquoted Bearer redaction and non-secret diagnostics', () => {
    expect(
      sanitizeLinearErrorMessage(`HTTP 401 Authorization: Bearer ${BEARER_TOKEN}\n    at fetch`)
    ).toBe('HTTP 401 Authorization: Bearer [REDACTED]')
    const accessError = toLinearAccessError(new Error('Authorization: permission denied'))
    expect(accessError.code).toBe('linear_permission_denied')
    expect(accessError.message).toBe('Authorization: permission denied')
  })
})
