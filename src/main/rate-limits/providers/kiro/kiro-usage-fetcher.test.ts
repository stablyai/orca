import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveKiroCliDatabasePaths, resolveKiroIdeTokenPath } from './kiro-auth'
import { mapKiroUsageLimits, parseKiroResetTimestampMs } from './kiro-usage-mapping'
import { readKiroAccountStatus, readProfileRegion, resolveKiroUsage } from './kiro-usage-fetcher'
import { withoutResetWindows } from '../../service/service-result-policy'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const FUTURE_EXPIRY = '2026-12-10T13:00:00.000Z'
const PAST_EXPIRY = '2026-12-10T11:00:00.000Z'
const US_PROFILE = 'arn:aws:codewhisperer:us-east-1:111122223333:profile/TEST123'
const EU_PROFILE = 'arn:aws:codewhisperer:eu-central-1:111122223333:profile/TESTEU'

describe('Kiro credential paths and ARN parsing', () => {
  it('resolves platform-specific kiro-cli SQLite paths and Kiro IDE cache path', () => {
    expect(
      resolveKiroCliDatabasePaths(
        { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
        'C:\\Users\\dev',
        'win32'
      )
    ).toEqual([join('C:\\Users\\dev\\AppData\\Local', 'kiro-cli', 'data.sqlite3')])

    expect(resolveKiroCliDatabasePaths({}, '/Users/dev', 'darwin')).toEqual([
      join('/Users/dev', 'Library', 'Application Support', 'kiro-cli', 'data.sqlite3'),
      join('/Users/dev', '.local', 'share', 'kiro-cli', 'data.sqlite3')
    ])

    expect(
      resolveKiroCliDatabasePaths({ XDG_DATA_HOME: '/srv/xdg' }, '/home/dev', 'linux')
    ).toEqual([join('/srv/xdg', 'kiro-cli', 'data.sqlite3')])

    expect(resolveKiroIdeTokenPath('/home/dev')).toBe(
      join('/home/dev', '.aws', 'sso', 'cache', 'kiro-auth-token.json')
    )
  })

  it('validates CodeWhisperer profile ARNs strictly and rejects whitespace or foreign ARNs', () => {
    expect(readProfileRegion(US_PROFILE)).toBe('us-east-1')
    expect(readProfileRegion(EU_PROFILE)).toBe('eu-central-1')
    expect(readProfileRegion('arn:aws:s3:us-east-1:111122223333:profile/TEST')).toBeNull()
    expect(readProfileRegion(`${US_PROFILE} evil`)).toBeNull()
  })
})

describe('mapKiroUsageLimits', () => {
  it('maps monthly plan credits, overage balance, and Unix-second or ISO resets', () => {
    const resetIso = '2027-01-01T00:00:00.000Z'
    expect(parseKiroResetTimestampMs(1798761600)).toBe(Date.parse(resetIso))
    expect(parseKiroResetTimestampMs(resetIso)).toBe(Date.parse(resetIso))
    expect(parseKiroResetTimestampMs(12345)).toBeNull()

    const mapped = mapKiroUsageLimits(
      {
        nextDateReset: 1798761600,
        subscriptionInfo: { subscriptionTitle: 'KIRO PRO+' },
        overageConfiguration: { overageStatus: 'ENABLED' },
        usageBreakdownList: [
          {
            resourceType: 'CREDIT',
            currentUsageWithPrecision: 1200,
            usageLimitWithPrecision: 1000,
            currentOveragesWithPrecision: 200,
            overageCapWithPrecision: 500
          }
        ]
      },
      { source: 'oauth', credentialSource: 'kiro-cli', authProvenance: 'hmac' }
    )

    expect(mapped.status).toBe('ok')
    expect(mapped.planType).toBe('KIRO PRO+')
    expect(mapped.monthly).toEqual({
      usedPercent: 100,
      windowMinutes: 43_200,
      resetsAt: Date.parse(resetIso),
      resetDescription: null,
      usedAmount: 1000,
      limitAmount: 1000,
      unit: 'credits'
    })
    expect(mapped.extraUsage).toEqual({
      unit: 'credits',
      enabled: true,
      disabledReason: null,
      resetsAt: Date.parse(resetIso),
      balance: 300,
      unlimited: false
    })
  })

  it('maps free trial and separated bonuses without losing the meter', () => {
    const mapped = mapKiroUsageLimits(
      {
        nextDateReset: '2027-01-01T00:00:00.000Z',
        subscriptionInfo: { subscriptionTitle: 'KIRO FREE' },
        usageBreakdownList: [
          {
            resourceType: 'CREDIT',
            currentUsageWithPrecision: 0,
            usageLimitWithPrecision: 0,
            freeTrialInfo: {
              freeTrialStatus: 'ACTIVE',
              currentUsageWithPrecision: 125,
              usageLimitWithPrecision: 500,
              freeTrialExpiry: '2027-01-15T00:00:00.000Z'
            },
            bonuses: [
              {
                status: 'ACTIVE',
                currentUsageWithPrecision: 20,
                usageLimitWithPrecision: 100,
                expiresAt: '2027-02-01T00:00:00.000Z'
              }
            ]
          }
        ]
      },
      { source: 'oauth', credentialSource: 'kiro-ide', authProvenance: 'hmac' }
    )

    expect(mapped.status).toBe('ok')
    expect(mapped.monthly?.usedPercent).toBe(25)
    expect(mapped.buckets).toEqual([
      {
        id: 'bonus-credits',
        name: 'Bonus credits',
        usedPercent: 20,
        windowMinutes: 43_200,
        resetsAt: Date.parse('2027-02-01T00:00:00.000Z'),
        resetDescription: null,
        usedAmount: 20,
        limitAmount: 100,
        unit: 'credits'
      }
    ])
  })
})

describe('resolveKiroUsage', () => {
  it('skips HTTP for expired tokens and falls back to a fresh Kiro IDE token', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const expiredResult = await resolveKiroUsage({
      nowMs: NOW,
      dbPaths: ['/fake/data.sqlite3'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'expired-token',
          expiresAt: PAST_EXPIRY,
          profileArn: US_PROFILE,
          region: 'us-east-1',
          authKind: 'odic'
        }
      }),
      readIdeFile: async () => {
        const err = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        throw err
      },
      fetchImpl
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(expiredResult.configured).toBe(true)
    expect(expiredResult.rateLimits.status).toBe('error')
    expect(expiredResult.rateLimits.usageMetadata?.failureKind).toBe('delegated-refresh-required')

    fetchImpl.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          nextDateReset: '2027-01-01T00:00:00.000Z',
          subscriptionInfo: { subscriptionTitle: 'KIRO PRO' },
          usageBreakdownList: [
            {
              resourceType: 'CREDIT',
              currentUsageWithPrecision: 250,
              usageLimitWithPrecision: 1000
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const ideFallback = await resolveKiroUsage({
      nowMs: NOW,
      dbPaths: ['/fake/data.sqlite3'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'expired-cli',
          expiresAt: PAST_EXPIRY,
          profileArn: US_PROFILE,
          region: 'us-east-1',
          authKind: 'odic'
        }
      }),
      readIdeFile: async () =>
        JSON.stringify({
          accessToken: 'fresh-ide-token',
          refreshToken: 'ide-refresh-secret',
          expiresAt: FUTURE_EXPIRY,
          profileArn: EU_PROFILE
        }),
      fetchImpl
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://q.eu-central-1.amazonaws.com/')
    expect(ideFallback.rateLimits.status).toBe('ok')
    expect(ideFallback.rateLimits.monthly?.usedPercent).toBe(25)
    expect(ideFallback.rateLimits.usageMetadata?.credentialSource).toBe('kiro-ide')
    expect(JSON.stringify(ideFallback)).not.toContain('ide-refresh-secret')
  })

  it('blocks unallowlisted AWS regions and redacts bearer tokens from network errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const badRegion = await resolveKiroUsage({
      nowMs: NOW,
      dbPaths: ['/fake/data.sqlite3'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'tok-secret-999',
          expiresAt: FUTURE_EXPIRY,
          profileArn: 'arn:aws:codewhisperer:ap-northeast-1:111122223333:profile/BAD',
          region: 'ap-northeast-1',
          authKind: 'odic'
        }
      }),
      fetchImpl
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(badRegion.rateLimits.usageMetadata?.failureKind).toBe('usage-unavailable')

    fetchImpl.mockRejectedValueOnce(new Error('TLS failed for Bearer tok-secret-999'))
    const netErr = await resolveKiroUsage({
      nowMs: NOW,
      dbPaths: ['/fake/data.sqlite3'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'tok-secret-999',
          expiresAt: FUTURE_EXPIRY,
          profileArn: US_PROFILE,
          region: 'us-east-1',
          authKind: 'odic'
        }
      }),
      fetchImpl
    })
    expect(netErr.rateLimits.status).toBe('error')
    expect(netErr.rateLimits.usageMetadata?.failureKind).toBe('network')
    expect(netErr.rateLimits.error).not.toContain('tok-secret-999')
    expect(netErr.rateLimits.error).toContain('[redacted]')
  })

  it('classifies 401/403 as delegated-refresh-required and honors 429 Retry-After', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(
        new Response('slow down', { status: 429, headers: { 'Retry-After': '120' } })
      )

    const baseOpts = {
      nowMs: NOW,
      dbPaths: ['/fake/data.sqlite3'],
      readCliCredentials: async () => ({
        status: 'ok' as const,
        credentials: {
          accessToken: 'live-token',
          expiresAt: FUTURE_EXPIRY,
          profileArn: US_PROFILE,
          region: 'us-east-1',
          authKind: 'odic' as const
        }
      }),
      fetchImpl
    }

    const authFail = await resolveKiroUsage(baseOpts)
    expect(authFail.rateLimits.usageMetadata?.failureKind).toBe('delegated-refresh-required')

    const rateLimited = await resolveKiroUsage(baseOpts)
    expect(rateLimited.rateLimits.usageMetadata?.failureKind).toBe('rate-limited')
    expect(rateLimited.rateLimits.usageMetadata?.retryAtMs).toBe(NOW + 120_000)
  })

  it('distinguishes no-profile logins in authProvenance, reads account status locally, and drops expired overage on reset', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            nextDateReset: '2027-01-01T00:00:00.000Z',
            usageBreakdownList: [
              {
                resourceType: 'CREDIT',
                currentUsageWithPrecision: 100,
                usageLimitWithPrecision: 1000
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    )
    const loginA = await resolveKiroUsage({
      nowMs: NOW,
      dbPaths: ['/fake/a'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'social-token-A',
          expiresAt: FUTURE_EXPIRY,
          profileArn: null,
          region: 'us-east-1',
          authKind: 'social'
        }
      }),
      fetchImpl
    })
    const loginB = await resolveKiroUsage({
      nowMs: NOW,
      dbPaths: ['/fake/b'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'social-token-B',
          expiresAt: FUTURE_EXPIRY,
          profileArn: null,
          region: 'us-east-1',
          authKind: 'social'
        }
      }),
      fetchImpl
    })
    expect(loginA.rateLimits.usageMetadata?.authProvenance).not.toBe(
      loginB.rateLimits.usageMetadata?.authProvenance
    )

    const localStatus = await readKiroAccountStatus({
      nowMs: NOW,
      dbPaths: ['/fake/a'],
      readCliCredentials: async () => ({
        status: 'ok',
        credentials: {
          accessToken: 'social-token-A',
          expiresAt: FUTURE_EXPIRY,
          profileArn: US_PROFILE,
          region: 'us-east-1',
          authKind: 'odic'
        }
      })
    })
    expect(localStatus).toEqual({
      signedIn: true,
      planType: null,
      region: 'us-east-1',
      credentialSource: 'kiro-cli',
      tokenFresh: true,
      error: null
    })

    const pruned = withoutResetWindows(
      {
        provider: 'kiro',
        session: null,
        weekly: null,
        monthly: null,
        extraUsage: {
          unit: 'credits',
          enabled: true,
          disabledReason: null,
          resetsAt: NOW - 1_000,
          balance: 200,
          unlimited: false
        },
        updatedAt: NOW - 60_000,
        error: null,
        status: 'ok'
      },
      NOW
    )
    expect(pruned.extraUsage).toBeNull()
  })
})
