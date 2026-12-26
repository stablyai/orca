import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetGhRateLimitBreaker,
  classifyGhRateLimitBucket,
  explicitGhApiEndpointHostname,
  getGhRateLimitBlockedUntilMs,
  ghRateLimitRoute,
  ghRateLimitScopeKey,
  isGhRateLimitProbe,
  parseGhRateLimitScopeKey,
  recordGhPrimaryRateLimit
} from './gh-rate-limit-breaker'
import { argsLookIdempotent } from './gh-idempotency'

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

  it('classifies full GitHub and GHES API URLs for buckets, probes, routes, and GraphQL idempotency', () => {
    expect(classifyGhRateLimitBucket(['api', 'https://api.github.com/graphql'])).toBe('graphql')
    expect(classifyGhRateLimitBucket(['api', 'https://ghe.example.com/api/graphql'])).toBe(
      'graphql'
    )
    expect(
      classifyGhRateLimitBucket(['api', 'https://ghe.example.com/api/v3/search/issues?q=bug'])
    ).toBe('search')

    expect(isGhRateLimitProbe(['api', 'https://api.github.com/rate_limit'])).toBe(true)
    expect(isGhRateLimitProbe(['api', 'https://ghe.example.com/api/v3/rate_limit'])).toBe(true)

    expect(
      ghRateLimitRoute(['api', 'https://api.github.com/repos/org/repo/pulls/42/comments'])
    ).toBe('pulls/*/comments')
    expect(
      ghRateLimitRoute(['api', 'https://ghe.example.com/api/v3/repos/org/repo/actions/runs/9'])
    ).toBe('actions/runs')

    expect(
      argsLookIdempotent([
        'api',
        'https://ghe.example.com/api/graphql',
        '-f',
        'query=query { viewer { login } }'
      ])
    ).toBe(true)
    expect(
      argsLookIdempotent([
        'api',
        'https://ghe.example.com/api/graphql',
        '-f',
        'query=mutation { closeIssue(input: {}) { clientMutationId } }'
      ])
    ).toBe(false)

    expect(explicitGhApiEndpointHostname(['api', 'https://api.github.com/search/issues'])).toBe(
      'github.com'
    )
    expect(explicitGhApiEndpointHostname(['api', 'https://api.acme.ghe.com/search/issues'])).toBe(
      'acme.ghe.com'
    )
    expect(
      explicitGhApiEndpointHostname(['api', 'https://ghe.example.com/api/v3/search/issues'])
    ).toBe('ghe.example.com')

    const now = 1_000_000
    const gheScope = ghRateLimitScopeKey(
      'native',
      explicitGhApiEndpointHostname(['api', 'https://ghe.example.com/api/v3/search/issues']) ??
        'github.com'
    )
    const githubScope = ghRateLimitScopeKey('native', 'github.com')
    recordGhPrimaryRateLimit('search', now + 60_000, gheScope, 'search/*')
    expect(getGhRateLimitBlockedUntilMs('search', now, gheScope, 'search/*')).toBe(now + 60_000)
    expect(getGhRateLimitBlockedUntilMs('search', now, githubScope, 'search/*')).toBeNull()
  })
})
