import { describe, expect, it } from 'vitest'
import { readAgyCredentialEmail } from './native-credential-codec'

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

    // Malformed JSON and oversized input never throw
    expect(readAgyCredentialEmail('{not json')).toBeNull()
    expect(readAgyCredentialEmail('[]')).toBeNull()
    expect(readAgyCredentialEmail('a'.repeat(65 * 1024))).toBeNull()
  })
})
