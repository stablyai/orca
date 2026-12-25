import { describe, expect, it } from 'vitest'
import { parseAntigravityNativeCredential, readAgyCredentialEmail } from './native-credential-codec'

it('keeps which slot a login belongs to and rejects a malformed unified marker', () => {
  const token = { access_token: 'synthetic' }
  const unified = JSON.stringify({ auth_method: 'business', unified: true, token })
  expect(parseAntigravityNativeCredential(unified)).toMatchObject({
    contents: unified,
    authMethod: 'business',
    unified: true
  })
  expect(
    parseAntigravityNativeCredential(JSON.stringify({ auth_method: 'consumer', token })).unified
  ).toBe(false)
  expect(parseAntigravityNativeCredential(JSON.stringify(token)).unified).toBe(false)
  expect(() =>
    parseAntigravityNativeCredential(JSON.stringify({ auth_method: '', unified: 'yes', token }))
  ).toThrow('could not be decoded')
  // A unified login is never read as a legacy one, even with its token at the top level.
  expect(() =>
    parseAntigravityNativeCredential(JSON.stringify({ ...token, unified: true }))
  ).toThrow('could not be decoded')
})

describe('readAgyCredentialEmail', () => {
  it('reads trimmed top-level id_token_email and rejects invalid or missing values', () => {
    expect(
      readAgyCredentialEmail(
        JSON.stringify({
          auth_method: 'consumer',
          id_token_email: '  pat.rivera@example.com  ',
          token: { access_token: 'synthetic' }
        })
      )
    ).toBe('pat.rivera@example.com')

    expect(
      readAgyCredentialEmail(
        JSON.stringify({ auth_method: 'consumer', token: { access_token: 'synthetic' } })
      )
    ).toBeNull()

    expect(
      readAgyCredentialEmail(
        JSON.stringify({ id_token_email: 123, token: { access_token: 'synthetic' } })
      )
    ).toBeNull()

    expect(
      readAgyCredentialEmail(
        JSON.stringify({ id_token_email: 'not-an-email', token: { access_token: 'synthetic' } })
      )
    ).toBeNull()

    // Degenerate @ shapes, internal whitespace, and C0/C1 control characters are rejected
    for (const invalid of [
      '@',
      '@example.com',
      'user@',
      'a@b@c.com',
      'pat@example.com\n\u001b[31mINJECTED',
      'a\rb@c.com',
      'a b@example.com',
      'pat@example.com\u0085'
    ]) {
      expect(
        readAgyCredentialEmail(
          JSON.stringify({ id_token_email: invalid, token: { access_token: 'synthetic' } })
        )
      ).toBeNull()
    }

    expect(
      readAgyCredentialEmail(
        JSON.stringify({
          id_token_email: `${'a'.repeat(310)}@example.com`,
          token: { access_token: 'synthetic' }
        })
      )
    ).toBeNull()

    // Legacy shape (top-level access_token, no id_token_email)
    expect(readAgyCredentialEmail(JSON.stringify({ access_token: 'synthetic' }))).toBeNull()

    // Nested token.id_token_email fallback (matching value.id_token ?? token.id_token)
    expect(
      readAgyCredentialEmail(
        JSON.stringify({
          auth_method: 'oauth',
          token: { access_token: 't', id_token_email: '  nested@example.com  ' }
        })
      )
    ).toBe('nested@example.com')

    // Malformed JSON and oversized input never throw
    expect(readAgyCredentialEmail('{not json')).toBeNull()
    expect(readAgyCredentialEmail('[]')).toBeNull()
    expect(readAgyCredentialEmail('a'.repeat(65 * 1024))).toBeNull()
  })
})
