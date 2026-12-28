import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetGhRateLimitBreaker,
  getGhRateLimitBlockedUntilMs,
  ghRateLimitScopeKey,
  parseGhRateLimitScopeKey,
  recordGhPrimaryRateLimit
} from './gh-rate-limit-breaker'

afterEach(() => {
  _resetGhRateLimitBreaker()
})

describe('gh-rate-limit-breaker account scope codec and isolation', () => {
  it('round-trips native and WSL scopes while preserving login casing and LDAP @ logins', () => {
    const cases = [
      {
        scope: ghRateLimitScopeKey('native', 'GitHub.com'),
        expected: { runtime: 'native', host: 'github.com' }
      },
      {
        scope: ghRateLimitScopeKey('native', 'GitHub.com', 'AmethystLiang'),
        expected: { runtime: 'native', host: 'github.com', accountUser: 'AmethystLiang' }
      },
      {
        scope: ghRateLimitScopeKey('wsl:ubuntu', 'GHE.Corp.Com:8443', 'Alice@Corp.Com'),
        expected: {
          runtime: 'wsl',
          wslDistro: 'ubuntu',
          host: 'ghe.corp.com:8443',
          accountUser: 'Alice@Corp.Com'
        }
      }
    ]
    for (const { scope, expected } of cases) {
      expect(parseGhRateLimitScopeKey(scope)).toEqual(expected)
    }
  })

  it('isolates primary rate-limit blocks per bound account on the same host', () => {
    const now = 1_000_000
    const blockedUntil = now + 60_000
    const aliceScope = ghRateLimitScopeKey('native', 'github.com', 'Alice')
    const bobScope = ghRateLimitScopeKey('native', 'github.com', 'Bob')
    const ambientScope = ghRateLimitScopeKey('native', 'github.com')

    recordGhPrimaryRateLimit('core', blockedUntil, aliceScope)

    expect(getGhRateLimitBlockedUntilMs('core', now, aliceScope)).toBe(blockedUntil)
    expect(getGhRateLimitBlockedUntilMs('core', now, bobScope)).toBeNull()
    expect(getGhRateLimitBlockedUntilMs('core', now, ambientScope)).toBeNull()
  })
})
