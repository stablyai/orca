import { describe, expect, it } from 'vitest'
import {
  compareCodexAuthFreshness,
  readCodexAuthIdentity,
  readCodexJwtExpiryMs
} from './codex-auth-identity'

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

describe('codex-auth-identity', () => {
  it('returns null from readCodexJwtExpiryMs when exp is a blank string', () => {
    expect(readCodexJwtExpiryMs(makeJwt({ exp: '' }))).toBeNull()
    expect(readCodexJwtExpiryMs(makeJwt({ exp: '   ' }))).toBeNull()
  })

  it('falls back past blank numeric freshness claims instead of coercing them to 0', () => {
    const candidate = JSON.stringify({
      tokens: {
        expires_at: '   ',
        expiresAt: 1_800_000_000
      }
    })
    const baseline = JSON.stringify({
      tokens: {
        expires_at: 1_700_000_000
      }
    })
    expect(compareCodexAuthFreshness(candidate, baseline)).toBe(1)

    const unknown = JSON.stringify({ tokens: { expires_at: '' } })
    expect(compareCodexAuthFreshness(unknown, baseline)).toBeNull()
  })

  it('falls back past blank primary string claims in readCodexAuthIdentity', () => {
    const jwt = makeJwt({
      email: '   ',
      chatgpt_account_id: 'acct-fallback',
      'https://api.openai.com/auth': {
        chatgpt_account_id: '',
        workspace_account_id: '  '
      },
      'https://api.openai.com/profile': {
        email: 'user@example.com'
      }
    })
    const contents = JSON.stringify({
      tokens: {
        id_token: '  ',
        idToken: jwt,
        account_id: '',
        accountId: 'acct-token'
      }
    })
    expect(readCodexAuthIdentity(contents)).toEqual({
      email: 'user@example.com',
      providerAccountId: 'acct-token',
      workspaceLabel: null,
      workspaceAccountId: 'acct-token'
    })
  })
})
