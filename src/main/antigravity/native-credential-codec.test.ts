import { describe, expect, it } from 'vitest'
import { antigravityAccountState } from './native-account-state'
import {
  parseAntigravityNativeCredential,
  readAgyCredentialEmail
} from './native-credential-codec'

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

    // Malformed JSON and oversized input never throw
    expect(readAgyCredentialEmail('{not json')).toBeNull()
    expect(readAgyCredentialEmail('[]')).toBeNull()
    expect(readAgyCredentialEmail('a'.repeat(65 * 1024))).toBeNull()
  })

  it('derives currentAccount.email from the active saved account when a cached login has email: null', () => {
    const state = antigravityAccountState(
      {
        selectedAccountId: 'acct-1',
        accounts: [
          {
            id: 'acct-1',
            email: null,
            subject: null,
            authMethod: 'consumer',
            createdAt: 1,
            updatedAt: 1,
            credentials: JSON.stringify({
              auth_method: 'consumer',
              id_token_email: 'pat.rivera@example.com',
              token: { access_token: 'synthetic' }
            })
          }
        ]
      },
      {
        email: null,
        subject: null,
        authMethod: 'consumer',
        accountId: 'acct-1',
        expiryRead: true
      },
      false,
      100
    )

    expect(state.accounts[0]?.email).toBe('pat.rivera@example.com')
    expect(state.currentAccount?.email).toBe('pat.rivera@example.com')
    expect(state.currentAccount?.identityKnown).toBe(false)
  })
})

describe('parseAntigravityNativeCredential', () => {
  it('extracts trimmed id_token_email into emailHint without synthesizing a subject', () => {
    const agy1525 = JSON.stringify({
      auth_method: 'oauth',
      id_token_email: '  headless@example.invalid  ',
      token: {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expiry: '2030-01-01T00:00:00Z'
      }
    })
    const parsed = parseAntigravityNativeCredential(agy1525)
    expect(parsed.emailHint).toBe('headless@example.invalid')
    expect(parsed.identity).toBeNull()
    expect(parsed.authMethod).toBe('oauth')
    expect(parsed.accessToken).toBe('access-1')
    expect(parsed.refreshToken).toBe('refresh-1')
  })

  it('falls back to nested token.id_token_email and ignores blank or non-string values', () => {
    const nested = parseAntigravityNativeCredential(
      JSON.stringify({
        auth_method: 'oauth',
        token: {
          access_token: 'access-2',
          id_token_email: 'nested@example.invalid'
        }
      })
    )
    expect(nested.emailHint).toBe('nested@example.invalid')
    expect(nested.identity).toBeNull()

    for (const bad of ['', '   ', null, 42, {}]) {
      const parsed = parseAntigravityNativeCredential(
        JSON.stringify({
          auth_method: 'oauth',
          id_token_email: bad,
          token: { access_token: 'access-3' }
        })
      )
      expect(parsed.emailHint).toBeNull()
      expect(parsed.identity).toBeNull()
    }
  })
})
