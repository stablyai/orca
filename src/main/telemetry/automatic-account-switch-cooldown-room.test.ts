import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { indexAccountUsageObservations } from '../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type * as FallbackCooldowns from '../../shared/settings/account-fallback-cooldowns'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  AUTOMATIC_ACCOUNT_SWITCH_COOLDOWN_ROOMS,
  automaticAccountSwitchAttemptSchema
} from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import {
  createCodexAccountRecord,
  createManagedAuth,
  encodeJwtPart
} from '../codex-accounts/runtime-home/runtime-home-service-test-harness'
import type { Store } from '../persistence/loading-store/store'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}

const fakeInstances: FakePostHog[] = []

class FakePostHog {
  captured: CapturedMessage[] = []
  constructor() {
    fakeInstances.push(this)
  }
  optOut(): Promise<void> {
    return Promise.resolve()
  }
  optIn(): Promise<void> {
    return Promise.resolve()
  }
  capture(message: CapturedMessage): void {
    this.captured.push(message)
  }
  on(): () => void {
    return () => {}
  }
  flush(): Promise<void> {
    return Promise.resolve()
  }
  shutdown(): Promise<void> {
    return Promise.resolve()
  }
}

vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))
vi.mock('electron', () => ({ app: { isPackaged: false } }))

function makeStore(): Store {
  const settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    automaticAccountSwitching: true,
    telemetry: {
      optedIn: true,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false
    }
  }
  const stub = {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: vi.fn(),
    getRepos: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only Store methods used by initTelemetry/track.
  return stub as unknown as Store
}

describe('automatic account switch cooldown_room telemetry', () => {
  const CLEAR_ENV_VARS = [
    'ORCA_TELEMETRY_DISABLED',
    'DO_NOT_TRACK',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ] as const

  beforeEach(() => {
    vi.resetModules()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    for (const envVar of CLEAR_ENV_VARS) {
      vi.stubEnv(envVar, '')
    }
  })

  afterEach(() => {
    vi.doUnmock('../../shared/settings/account-fallback-cooldowns')
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('validates cooldown_room only on all-cooling-down skips', () => {
    for (const cooldown_room of AUTOMATIC_ACCOUNT_SWITCH_COOLDOWN_ROOMS) {
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider: 'codex',
          surface: 'chat',
          outcome: 'skipped',
          skip_reason: 'all-cooling-down',
          cooldown_room,
          onward: false,
          hop: 0,
          runtime: 'local'
        }).success
      ).toBe(true)
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider: 'codex',
          surface: 'chat',
          outcome: 'skipped',
          skip_reason: 'all-paused',
          cooldown_room,
          onward: false,
          hop: 0,
          runtime: 'local'
        }).success
      ).toBe(false)
      expect(
        automaticAccountSwitchAttemptSchema.safeParse({
          provider: 'codex',
          surface: 'chat',
          outcome: 'moved',
          cooldown_room,
          onward: false,
          hop: 0,
          runtime: 'local'
        }).success
      ).toBe(false)
    }
  })

  it('reports later_cycle independently when the renewal rule is disabled or broken', async () => {
    // Disable the renewal rule by returning raw cooldowns from effectiveProviderCooldowns.
    vi.doMock('../../shared/settings/account-fallback-cooldowns', async () => {
      const actual = await vi.importActual<typeof FallbackCooldowns>(
        '../../shared/settings/account-fallback-cooldowns'
      )
      return {
        ...actual,
        effectiveProviderCooldowns: (
          s: Parameters<typeof actual.effectiveProviderCooldowns>[0],
          p: Parameters<typeof actual.effectiveProviderCooldowns>[1]
        ) => s.accountCooldowns?.[p]
      }
    })

    const root = mkdtempSync(join(tmpdir(), 'orca-switch-telemetry-room-'))
    installFakeAppEnvironment({ getPath: () => root, getVersion: () => '1.5.0' })
    const NOW = 1_800_000_000_000
    const DAY = 24 * 60 * 60_000
    const jwt = (payload: Record<string, unknown>) =>
      [encodeJwtPart({ alg: 'none' }), encodeJwtPart(payload), ''].join('.')
    const mkCodex = (id: string) =>
      createCodexAccountRecord(
        id,
        `${id}@example.test`,
        id,
        createManagedAuth(
          root,
          id,
          JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
              account_id: id,
              access_token: jwt({ exp: (NOW + DAY) / 1000 }),
              refresh_token: 'fixture-refresh',
              id_token: jwt({
                email: `${id}@example.test`,
                'https://api.openai.com/auth': { chatgpt_account_id: id, workspace_account_id: id }
              })
            }
          })
        )
      )
    try {
      const client = await import('./client')
      const helper = await import('./automatic-account-switch-telemetry')
      const { resolveNextHostAccount } =
        await import('../providers/accounts/next-account-resolution')

      let runStart: (() => void) | undefined
      client.initTelemetry(makeStore(), (cb) => {
        runStart = cb
        return () => {}
      })
      runStart?.()
      await vi.waitFor(() => {
        expect(fakeInstances).toHaveLength(1)
      })

      const accounts = ['alpha', 'bravo', 'charlie'].map(mkCodex)
      const obs = indexAccountUsageObservations<ProviderRateLimits>(null, [
        {
          accountId: 'bravo',
          rateLimits: {
            provider: 'codex',
            updatedAt: NOW - 60_000,
            status: 'ok',
            error: null,
            session: {
              usedPercent: 0,
              windowMinutes: 300,
              resetsAt: NOW + 4 * 3_600_000,
              resetDescription: null
            },
            weekly: {
              usedPercent: 100,
              windowMinutes: 10_080,
              resetsAt: NOW + 4 * DAY,
              resetDescription: null
            },
            usageMetadata: {
              readingAccount: { accountId: 'bravo', runtime: 'host', wslDistro: null }
            }
          }
        },
        {
          accountId: 'charlie',
          rateLimits: {
            provider: 'codex',
            updatedAt: NOW - 60_000,
            status: 'ok',
            error: null,
            session: {
              usedPercent: 0,
              windowMinutes: 300,
              resetsAt: NOW + 4 * 3_600_000,
              resetDescription: null
            },
            weekly: {
              usedPercent: 8,
              windowMinutes: 10_080,
              resetsAt: NOW + 6 * DAY,
              resetDescription: null
            },
            usageMetadata: {
              readingAccount: { accountId: 'charlie', runtime: 'host', wslDistro: null }
            }
          }
        }
      ])
      const runResolve = (
        cooldowns: Record<string, number>,
        observations = obs,
        order = ['alpha', 'bravo', 'charlie'],
        fallbackCooldowns?: Record<string, number>
      ) =>
        resolveNextHostAccount({
          provider: 'codex',
          settings: {
            codexManagedAccounts: accounts,
            providerAccountOrder: { codex: order },
            ...(fallbackCooldowns ? { accountFallbackCooldowns: { codex: fallbackCooldowns } } : {})
          },
          observations,
          cooldowns,
          launchEnv: {},
          activeAccount: { id: 'alpha', home: join(root, 'codex-accounts', 'alpha', 'home') },
          affectedChats: [],
          skipHistoryCheck: true,
          now: NOW
        })

      // Rule disabled: charlie has a renewed named weekly mark, bravo has full-week all mark -> later_cycle wins.
      const broken = await runResolve({
        'v1:m:bravo:all': NOW + 4 * DAY,
        'v1:m:charlie:x.w.10080': NOW + 2 * DAY
      })
      expect(broken).toMatchObject({ reason: 'all-cooling-down', cooldownRoom: 'later_cycle' })

      // Renewed weekly mark beside a still-valid 5h mark on the same account -> other.
      const mixedValid = await runResolve({
        'v1:m:bravo:x.w.10080': NOW + 4 * DAY,
        'v1:m:charlie:x.w.10080': NOW + 2 * DAY,
        'v1:m:charlie:x.w.300': NOW + 4 * 3_600_000
      })
      expect(mixedValid).toMatchObject({ reason: 'all-cooling-down', cooldownRoom: 'other' })

      // Renewed weekly mark beside a still-standing credits guess from an older reading -> other.
      const olderObs = indexAccountUsageObservations<ProviderRateLimits>(null, [
        {
          accountId: 'charlie',
          rateLimits: {
            provider: 'codex',
            updatedAt: NOW - 2 * 3_600_000,
            status: 'ok',
            error: null,
            session: {
              usedPercent: 0,
              windowMinutes: 300,
              resetsAt: NOW + 4 * 3_600_000,
              resetDescription: null
            },
            weekly: {
              usedPercent: 8,
              windowMinutes: 10_080,
              resetsAt: NOW + 6 * DAY,
              resetDescription: null
            },
            usageMetadata: {
              readingAccount: { accountId: 'charlie', runtime: 'host', wslDistro: null }
            }
          }
        }
      ])
      const standingGuess = await runResolve(
        {
          'v1:m:bravo:all': NOW + 4 * DAY,
          'v1:m:charlie:x.w.10080': NOW + 2 * DAY,
          'v1:m:charlie:x.credits': NOW + 4 * 3_600_000
        },
        olderObs,
        ['alpha', 'bravo', 'charlie'],
        { 'v1:m:charlie:x.credits': NOW + 4 * 3_600_000 }
      )
      expect(standingGuess).toMatchObject({ reason: 'all-cooling-down', cooldownRoom: 'other' })

      // Unnamed Codex mark with usable no-spent-window reading -> unnamed_mark;
      // full-week reading or usage sign-out with unnamed mark -> other.
      const unnamedWithRoom = await runResolve({
        'v1:m:bravo:all': NOW + 4 * DAY,
        'v1:m:charlie:all': NOW + 2 * DAY
      })
      expect(unnamedWithRoom).toMatchObject({
        reason: 'all-cooling-down',
        cooldownRoom: 'unnamed_mark'
      })

      const unnamedFullWeek = await runResolve({
        'v1:m:bravo:all': NOW + 4 * DAY,
        'v1:m:charlie:x.w.10080': NOW + 6 * DAY
      })
      expect(unnamedFullWeek).toMatchObject({ reason: 'all-cooling-down', cooldownRoom: 'other' })

      const signedOutObs = indexAccountUsageObservations<ProviderRateLimits>(null, [
        {
          accountId: 'charlie',
          rateLimits: {
            provider: 'codex',
            updatedAt: NOW - 60_000,
            status: 'error',
            error: 'sign in required',
            session: {
              usedPercent: 0,
              windowMinutes: 300,
              resetsAt: NOW + 4 * 3_600_000,
              resetDescription: null
            },
            weekly: {
              usedPercent: 8,
              windowMinutes: 10_080,
              resetsAt: NOW + 6 * DAY,
              resetDescription: null
            },
            usageMetadata: {
              readingAccount: { accountId: 'charlie', runtime: 'host', wslDistro: null },
              signedOutAt: NOW
            }
          }
        }
      ])
      const unnamedSignedOut = await runResolve(
        { 'v1:m:bravo:all': NOW + 4 * DAY, 'v1:m:charlie:all': NOW + 2 * DAY },
        signedOutObs
      )
      expect(unnamedSignedOut).toMatchObject({ reason: 'all-cooling-down', cooldownRoom: 'other' })

      // Same-cycle and credit marks only -> other.
      const other = await runResolve({
        'v1:m:bravo:x.credits': NOW + 4 * DAY,
        'v1:m:charlie:x.w.10080': NOW + 6 * DAY
      })
      expect(other).toMatchObject({ reason: 'all-cooling-down', cooldownRoom: 'other' })

      // Successful switch does no extra raw cooldown indexing or room classification.
      const codec = await import('../../shared/agent-accounts/account-cooldown-codec')
      const indexSpy = vi.spyOn(codec, 'indexProviderCooldowns')
      const picked = await runResolve({ 'v1:m:bravo:all': NOW + 4 * DAY })
      expect(picked).toMatchObject({ candidate: { id: 'charlie' } })
      expect(indexSpy).toHaveBeenCalledTimes(1)
      indexSpy.mockRestore()

      const fakeCut = {
        id: 'sess-1',
        cut: { chain: 0 as const, turnItemId: 'turn-1', turnEndedAt: NOW - 1_000 },
        home: { variable: 'CODEX_HOME', path: join(root, 'codex-accounts', 'alpha', 'home') }
      }
      if ('reason' in broken) {
        helper.trackAutomaticAccountSwitchAttemptResult({
          provider: 'codex',
          surface: 'chat',
          result: {
            reasons: [{ cut: fakeCut, reason: broken.reason }],
            cooldownRoom: broken.cooldownRoom
          },
          onwardFallback: false,
          runtime: 'local'
        })
      }
      const attempts = (fakeInstances[0]?.captured ?? []).filter(
        (m) => m.event === 'automatic_account_switch_attempt'
      )
      expect(attempts).toHaveLength(1)
      expect(attempts[0]?.properties).toMatchObject({
        provider: 'codex',
        surface: 'chat',
        outcome: 'skipped',
        skip_reason: 'all-cooling-down',
        cooldown_room: 'later_cycle'
      })

      await client.shutdownTelemetry()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
