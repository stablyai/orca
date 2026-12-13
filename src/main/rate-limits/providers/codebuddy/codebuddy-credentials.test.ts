import { describe, expect, it } from 'vitest'
import { parseCodebuddyCredentials, resolveCodebuddyBaseUrl } from './codebuddy-credentials'

// All credential values are REDACTED; only field names, types and domains are real.
const CREDENTIAL_JSON = JSON.stringify({
  account: {
    uid: 'REDACTED-UID',
    nickname: 'REDACTED',
    phoneNumber: 'REDACTED'
  },
  auth: {
    accessToken: 'REDACTED-TOKEN',
    refreshToken: 'REDACTED-REFRESH',
    expiresIn: 2505600,
    refreshExpiresIn: 2505600,
    tokenType: 'bearer',
    domain: 'www.codebuddy.cn',
    lastRefreshTime: 1765000000000,
    expiresAt: 1767000000000,
    refreshExpiresAt: 1767000000000
  }
})

describe('parseCodebuddyCredentials', () => {
  it('reads only the token, uid, domain and expiry fields', () => {
    const parsed = parseCodebuddyCredentials(CREDENTIAL_JSON)
    expect(parsed).toEqual({
      accessToken: 'REDACTED-TOKEN',
      uid: 'REDACTED-UID',
      domain: 'www.codebuddy.cn',
      expiresAt: 1767000000000,
      refreshExpiresAt: 1767000000000
    })
  })

  it('never surfaces the refresh token', () => {
    const parsed = parseCodebuddyCredentials(CREDENTIAL_JSON)
    expect(parsed).not.toHaveProperty('refreshToken')
    expect(JSON.stringify(parsed)).not.toContain('REDACTED-REFRESH')
  })

  it('rejects files missing auth or account sections', () => {
    expect(parseCodebuddyCredentials('{"auth":{}}')).toBeNull()
    expect(parseCodebuddyCredentials('not json')).toBeNull()
    expect(
      parseCodebuddyCredentials(JSON.stringify({ auth: { accessToken: 'REDACTED' }, account: {} }))
    ).toBeNull()
  })

  it('accepts a numeric uid and treats missing expiries as unknown', () => {
    const parsed = parseCodebuddyCredentials(
      JSON.stringify({ account: { uid: 42 }, auth: { accessToken: 'REDACTED' } })
    )
    expect(parsed).toMatchObject({ uid: '42', domain: null, expiresAt: null })
  })
})

describe('resolveCodebuddyBaseUrl', () => {
  it('allows the documented China and international hosts', () => {
    expect(resolveCodebuddyBaseUrl('www.codebuddy.cn')).toBe('https://www.codebuddy.cn')
    expect(resolveCodebuddyBaseUrl('www.codebuddy.ai')).toBe('https://www.codebuddy.ai')
    expect(resolveCodebuddyBaseUrl('workbuddy.cn')).toBe('https://workbuddy.cn')
    expect(resolveCodebuddyBaseUrl('copilot.tencent.com')).toBe('https://copilot.tencent.com')
    expect(resolveCodebuddyBaseUrl('copilot.qq.com')).toBe('https://copilot.qq.com')
    expect(resolveCodebuddyBaseUrl('copilot-staging.qq.com')).toBe('https://copilot-staging.qq.com')
  })

  it('allows subdomains of allowlisted suffixes', () => {
    expect(resolveCodebuddyBaseUrl('api.codebuddy.cn')).toBe('https://api.codebuddy.cn')
  })

  it('refuses lookalike and foreign hosts so the token never leaves', () => {
    expect(resolveCodebuddyBaseUrl('codebuddy.cn.evil.test')).toBeNull()
    expect(resolveCodebuddyBaseUrl('notcodebuddy.cn')).toBeNull()
    expect(resolveCodebuddyBaseUrl('example.com')).toBeNull()
    expect(resolveCodebuddyBaseUrl(null)).toBeNull()
    expect(resolveCodebuddyBaseUrl('')).toBeNull()
    expect(resolveCodebuddyBaseUrl('www .codebuddy.cn')).toBeNull()
  })
})
