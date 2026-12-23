import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUsageWindowSections } from '../../../../shared/agent-usage/display/usage-provider-windows'
import {
  COPILOT_AIC_BUCKET_NAME,
  COPILOT_CHAT_BUCKET_NAME,
  COPILOT_COMPLETIONS_BUCKET_NAME
} from '../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import {
  normalizeGitHubHost,
  readCopilotCliLogin,
  readCopilotCliUserCache,
  resolveCopilotConfigPaths,
  resolveCopilotUserCachePaths
} from './copilot-cli-config'
import { resolveCopilotUsage } from './copilot-fetcher'
import { mapCopilotUserToRateLimits } from './copilot-usage-mapping'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-copilot-usage-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Copilot CLI AI credits usage provider (#47203)', () => {
  it('parses JSONC config.json (lastLoggedInUser and loggedInUsers) and resolves cross-platform paths', async () => {
    const dir = makeTempDir()
    const configPath = join(dir, 'config.json')
    writeFileSync(
      configPath,
      [
        '// Copilot CLI configuration',
        '{',
        '  "lastLoggedInUser": {',
        '    "host": "https://ghe.example.com",',
        '    "login": "WorkUser",',
        '  },',
        '}'
      ].join('\n')
    )
    expect(await readCopilotCliLogin(configPath)).toEqual({
      login: 'WorkUser',
      host: 'ghe.example.com'
    })
    expect(normalizeGitHubHost(undefined)).toBe('github.com')

    const fallbackConfigPath = join(dir, 'fallback-config.json')
    writeFileSync(
      fallbackConfigPath,
      JSON.stringify({
        loggedInUsers: [{ host: 'https://github.com', login: 'CamelUser' }]
      })
    )
    expect(await readCopilotCliLogin(fallbackConfigPath)).toEqual({
      login: 'CamelUser',
      host: 'github.com'
    })

    const linuxPaths = resolveCopilotConfigPaths('linux', { XDG_CONFIG_HOME: '/xdg/cfg' })
    expect(linuxPaths.at(-1)).toBe(join('/xdg/cfg', 'copilot', 'config.json'))
    expect(resolveCopilotConfigPaths('darwin', { COPILOT_HOME: '/custom/copilot' })).toEqual([
      join('/custom/copilot', 'config.json')
    ])
    expect(resolveCopilotUserCachePaths('linux', { XDG_CACHE_HOME: '/xdg/cache' })).toEqual([
      join('/xdg/cache', 'copilot', 'copilot-user-cache.json')
    ])
  })

  it('reads config.json and copilot-user-cache.json saved with a UTF-8 BOM (#77053)', async () => {
    const dir = makeTempDir()
    const bom = String.fromCharCode(0xfeff)
    const configPath = join(dir, 'config.json')
    writeFileSync(
      configPath,
      bom + JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'BomUser' } })
    )
    expect(await readCopilotCliLogin(configPath)).toEqual({ login: 'BomUser', host: 'github.com' })

    const cachePath = join(dir, 'copilot-user-cache.json')
    writeFileSync(
      cachePath,
      bom +
        JSON.stringify({
          copilotUserCache: {
            bom: {
              retrievedAt: '2026-12-03T12:00:00.000Z',
              response: {
                login: 'bomuser',
                copilot_plan: 'individual',
                quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
                quota_snapshots: { premium_interactions: { percent_remaining: 42 } }
              }
            }
          }
        })
    )
    const cached = await readCopilotCliUserCache('BomUser', {
      cachePaths: [cachePath],
      nowMs: Date.parse('2026-12-03T15:00:00.000Z')
    })
    expect(cached?.response.quota_snapshots?.premium_interactions?.percent_remaining).toBe(42)
  })

  it('filters copilot-user-cache.json strictly by login, host, freshness, and billing reset', async () => {
    const dir = makeTempDir()
    const cachePath = join(dir, 'copilot-user-cache.json')
    const nowMs = Date.parse('2026-12-03T15:00:00.000Z')
    writeFileSync(
      cachePath,
      JSON.stringify({
        copilotUserCache: {
          staleWork: {
            retrievedAt: '2026-11-01T00:00:00.000Z',
            response: {
              login: 'workuser',
              copilot_plan: 'business',
              endpoints: { api: 'https://api.ghe.example.com' },
              quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
              quota_snapshots: { premium_interactions: { percent_remaining: 50 } }
            }
          },
          expiredPeriod: {
            retrievedAt: '2026-12-03T14:00:00.000Z',
            response: {
              login: 'workuser',
              copilot_plan: 'business',
              endpoints: { api: 'https://api.ghe.example.com' },
              quota_reset_date_utc: '2026-12-01T00:00:00.000Z',
              quota_snapshots: { premium_interactions: { percent_remaining: 0 } }
            }
          },
          wrongHostSameLogin: {
            retrievedAt: '2026-12-03T14:30:00.000Z',
            response: {
              login: 'workuser',
              copilot_plan: 'individual_max',
              endpoints: { api: 'https://api.individual.githubcopilot.com' },
              quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
              quota_snapshots: { premium_interactions: { percent_remaining: 95 } }
            }
          },
          freshWork: {
            retrievedAt: '2026-12-03T12:00:00.000Z',
            response: {
              login: 'workuser',
              copilot_plan: 'business',
              endpoints: { api: 'https://api.ghe.example.com' },
              quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
              quota_snapshots: { premium_interactions: { percent_remaining: 7 } }
            }
          },
          personalNewer: {
            retrievedAt: '2026-12-03T13:00:00.000Z',
            response: {
              login: 'personaluser',
              copilot_plan: 'individual_max',
              endpoints: { api: 'https://api.individual.githubcopilot.com' },
              quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
              quota_snapshots: { premium_interactions: { percent_remaining: 99 } }
            }
          }
        }
      })
    )

    // Matches login + host, skips stale (>7d), skips expired reset period, and skips github.com entry.
    const matched = await readCopilotCliUserCache('WorkUser', {
      expectedHost: 'ghe.example.com',
      cachePaths: [cachePath],
      nowMs
    })
    expect(matched?.response.login).toBe('workuser')
    expect(matched?.response.quota_snapshots?.premium_interactions?.percent_remaining).toBe(7)

    // Once >7 days elapse, even freshWork is rejected as stale.
    const tooOld = await readCopilotCliUserCache('WorkUser', {
      expectedHost: 'ghe.example.com',
      cachePaths: [cachePath],
      nowMs: Date.parse('2026-12-15T00:00:00.000Z')
    })
    expect(tooOld).toBeNull()

    // Without an expected login, an ambiguous multi-account cache is refused instead of guessing.
    expect(await readCopilotCliUserCache(null, { cachePaths: [cachePath], nowMs })).toBeNull()
  })

  it('maps AIC, Chat, and Completions snapshots cleanly into buckets without an empty weekly row', () => {
    const limits = mapCopilotUserToRateLimits({
      login: 'nwparker',
      host: 'github.com',
      credentialSource: 'gh-cli',
      response: {
        login: 'nwparker',
        copilot_plan: 'individual_max',
        quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
        quota_snapshots: {
          premium_interactions: {
            entitlement: 20000,
            remaining: 19959,
            percent_remaining: 99.7,
            unlimited: false
          },
          chat: { percent_remaining: 100, unlimited: true },
          completions: { percent_remaining: 100, unlimited: true }
        }
      }
    })
    expect(limits.status).toBe('ok')
    expect(limits.planType).toBe('Max')
    expect(limits.buckets?.map((b) => [b.name, b.usedPercent])).toEqual([
      [COPILOT_AIC_BUCKET_NAME, 0.3],
      [COPILOT_CHAT_BUCKET_NAME, 0],
      [COPILOT_COMPLETIONS_BUCKET_NAME, 0]
    ])
    expect(
      getUsageWindowSections(limits).map((section) =>
        section.kind === 'bucket' ? section.name : section.kind
      )
    ).toEqual([COPILOT_AIC_BUCKET_NAME, COPILOT_CHAT_BUCKET_NAME, COPILOT_COMPLETIONS_BUCKET_NAME])
  })

  it('labels Copilot Free by SKU and omits quotas with no allowance instead of showing 100% used (#56769)', () => {
    const limits = mapCopilotUserToRateLimits({
      login: 'freeuser',
      host: 'github.com',
      credentialSource: 'gh-cli',
      response: {
        login: 'freeuser',
        access_type_sku: 'free_limited_copilot',
        copilot_plan: 'individual',
        quota_reset_date: '2027-01-01',
        quota_snapshots: {
          premium_interactions: {
            entitlement: 0,
            remaining: 0,
            has_quota: false,
            percent_remaining: 0
          },
          chat: { entitlement: 200, remaining: 200 },
          completions: { entitlement: 2000, remaining: 2000 }
        }
      }
    })
    expect(limits.status).toBe('ok')
    expect(limits.planType).toBe('Free')
    expect(limits.buckets?.map((b) => [b.name, b.usedPercent])).toEqual([
      [COPILOT_CHAT_BUCKET_NAME, 0],
      [COPILOT_COMPLETIONS_BUCKET_NAME, 0]
    ])
  })

  it('keeps an exhausted Pro AI credits quota at 100% used (#56769)', () => {
    const pro = mapCopilotUserToRateLimits({
      login: 'prouser',
      host: 'github.com',
      credentialSource: 'gh-cli',
      response: {
        login: 'prouser',
        access_type_sku: 'monthly_subscriber_quota',
        copilot_plan: 'individual',
        quota_snapshots: {
          premium_interactions: { entitlement: 300, remaining: 0, percent_remaining: 0 },
          chat: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true }
        }
      }
    })
    expect(pro.planType).toBe('Pro')
    expect(pro.buckets?.map((b) => [b.name, b.usedPercent])).toEqual([
      [COPILOT_AIC_BUCKET_NAME, 100],
      [COPILOT_CHAT_BUCKET_NAME, 0]
    ])
  })

  it('shows an unlimited Business seat whose org budget ran out as 100% used, not 0%', () => {
    const blocked = { unlimited: true, has_quota: false, percent_remaining: 100, entitlement: 0 }
    const business = mapCopilotUserToRateLimits({
      login: 'bizuser',
      host: 'github.com',
      credentialSource: 'gh-cli',
      response: {
        login: 'bizuser',
        copilot_plan: 'business',
        access_type_sku: 'copilot_for_business_seat_quota',
        quota_snapshots: { premium_interactions: blocked, chat: blocked, completions: blocked }
      }
    })
    expect(business.buckets?.map((b) => [b.name, b.usedPercent])).toEqual([
      [COPILOT_AIC_BUCKET_NAME, 100],
      [COPILOT_CHAT_BUCKET_NAME, 0],
      [COPILOT_COMPLETIONS_BUCKET_NAME, 0]
    ])
  })

  it('shows a blocked unlimited seat as 100% used even when overage is permitted', () => {
    const overage = mapCopilotUserToRateLimits({
      login: 'bizuser',
      host: 'github.com',
      credentialSource: 'gh-cli',
      response: {
        login: 'bizuser',
        copilot_plan: 'business',
        quota_snapshots: {
          premium_interactions: {
            unlimited: true,
            has_quota: false,
            overage_permitted: true,
            percent_remaining: 100,
            entitlement: 0
          }
        }
      }
    })
    expect(overage.buckets?.map((b) => [b.name, b.usedPercent])).toEqual([
      [COPILOT_AIC_BUCKET_NAME, 100]
    ])
  })

  it('reports token-billed Business seats with zero entitlement as unavailable, not 0% rows (#56769)', () => {
    const tokenBilled = { entitlement: 0, remaining: 0, percent_remaining: 100 }
    const business = mapCopilotUserToRateLimits({
      login: 'bizuser',
      host: 'github.com',
      credentialSource: 'gh-cli',
      response: {
        login: 'bizuser',
        copilot_plan: 'business',
        quota_snapshots: {
          premium_interactions: tokenBilled,
          chat: tokenBilled,
          completions: tokenBilled
        }
      }
    })
    expect(business.status).toBe('unavailable')
    expect(business.buckets).toEqual([])
  })

  it('pins host on gh fetch, rejects mismatched gh accounts, and falls back to verified CLI cache', async () => {
    const seenHosts: string[] = []
    const cliLogin = async () => ({ login: 'work-user', host: 'github.com' })
    const wrongGh = async (host: string) => {
      seenHosts.push(host)
      return {
        status: 'ok' as const,
        login: 'personal-user',
        response: {
          login: 'personal-user',
          copilot_plan: 'individual_pro',
          quota_snapshots: { premium_interactions: { percent_remaining: 99 } }
        }
      }
    }

    // With matching cache: uses Copilot CLI cache (7% remaining -> 93% used), never personal-user's 99%.
    const withCache = await resolveCopilotUsage({
      readCliLogin: cliLogin,
      readCliCache: async () => ({
        retrievedAtMs: 1_796_300_000_000,
        response: {
          login: 'work-user',
          copilot_plan: 'business',
          quota_snapshots: { premium_interactions: { percent_remaining: 7 } }
        }
      }),
      fetchGh: wrongGh
    })
    expect(seenHosts).toEqual(['github.com'])
    expect(withCache.accountStatus.source).toBe('cli-cache')
    expect(withCache.accountStatus.login).toBe('work-user')
    expect(withCache.accountStatus.mismatchLogin).toBe('personal-user')
    expect(withCache.rateLimits.buckets?.[0]?.usedPercent).toBe(93)

    // Without matching cache: reports mismatch instead of leaking personal-user's quota.
    const withoutCache = await resolveCopilotUsage({
      readCliLogin: cliLogin,
      readCliCache: async () => null,
      fetchGh: wrongGh
    })
    expect(withoutCache.rateLimits.status).toBe('unavailable')
    expect(withoutCache.rateLimits.buckets).toEqual([])
    expect(withoutCache.accountStatus.mismatchLogin).toBe('personal-user')
    expect(withoutCache.accountStatus.error).toContain('@personal-user')
    expect(withoutCache.accountStatus.error).toContain('@work-user')
  })

  it('keeps a cached reading ok and marks it as waiting on gh setup when gh cannot serve it (#76504)', async () => {
    const readCached = (
      fetchGh: NonNullable<Parameters<typeof resolveCopilotUsage>[0]>['fetchGh']
    ) =>
      resolveCopilotUsage({
        readCliLogin: async () => ({ login: 'work-user', host: 'github.com' }),
        readCliCache: async () => ({
          retrievedAtMs: 1_796_300_000_000,
          response: {
            login: 'work-user',
            quota_snapshots: { premium_interactions: { percent_remaining: 93 } }
          }
        }),
        fetchGh
      })

    const signedOut = await readCached(async () => ({
      status: 'error',
      message: 'gh: Not logged in',
      failureKind: 'missing-credentials'
    }))
    const mismatched = await readCached(async () => ({
      status: 'ok',
      login: 'personal-user',
      response: {
        login: 'personal-user',
        quota_snapshots: { premium_interactions: { percent_remaining: 99 } }
      }
    }))

    for (const { rateLimits } of [signedOut, mismatched]) {
      expect(rateLimits.status).toBe('ok')
      expect(rateLimits.buckets?.[0]?.usedPercent).toBe(7)
      expect(rateLimits.usageMetadata?.refreshNeedsGhSetup).toBe(true)
      // `isConfirmedSignedOut` turns this kind into a sign-in row that would hide the cached numbers.
      expect(rateLimits.usageMetadata?.failureKind).toBeUndefined()
    }
    expect(signedOut.rateLimits.error).toContain('gh auth login')
    expect(mismatched.rateLimits.error).toContain('@personal-user')
  })

  it('does not spawn gh when no Copilot CLI login or cache exists', async () => {
    let ghCalled = false
    const result = await resolveCopilotUsage({
      readCliLogin: async () => null,
      readCliCache: async () => null,
      fetchGh: async () => {
        ghCalled = true
        return { status: 'error', message: 'should not run', failureKind: 'unknown' }
      }
    })
    expect(ghCalled).toBe(false)
    expect(result.configured).toBe(false)
    expect(result.rateLimits.status).toBe('unavailable')
  })
})
