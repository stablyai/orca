import { expect, it } from 'vitest'
import { usageLimitFromBlockers } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageLimitAccountSources } from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  accountHoldVerdict,
  recordQuotaDemand
} from './structured-agent-session-usage-limit-account-verdict'
import { record, SESSION } from './testing/structured-agent-session-restart-resume.test-fixture'

it.each(['claude', 'codex'] as const)(
  'only releases a deadline-only %s stop on fresh room after redemption',
  (provider) => {
    const now = 1_800_000_000_000
    const resetsAt = now + 3_600_000
    const turnEndedAt = now - 120_000
    const redeemedAt = now - 60_000
    const updatedAt = now - 30_000
    const session = { usedPercent: 0, windowMinutes: 300, resetsAt, resetDescription: null }
    const weekly = { ...session, usedPercent: 70, windowMinutes: 10080 }
    const reading: ProviderRateLimits = {
      provider,
      session,
      weekly,
      updatedAt,
      status: 'ok',
      error: null
    }
    const deadline = (
      reset?: number,
      changes?: Partial<ProviderRateLimits>,
      window?: 'weeklyModel' | 'credits'
    ) =>
      accountHoldVerdict({
        cut: { turnItemId: 'turn', resetsAt, turnEndedAt, window },
        movedCut: false,
        awaitingRoom: false,
        relaunched: false,
        scope: {
          scope: 'host',
          account: {
            key: 'login',
            redeemedAt: reset,
            read: () => ({ ...reading, ...changes }),
            refresh: () => false
          }
        },
        hold: { cut: 'turn' },
        demand: recordQuotaDemand({ provider }),
        now,
        roomAt: () => undefined
      }).resetsAt
    expect(deadline(redeemedAt)).toBe(updatedAt)
    expect(deadline()).toBe(resetsAt)
    expect(deadline(turnEndedAt)).toBe(resetsAt)
    expect(deadline(redeemedAt, { updatedAt: redeemedAt - 1 })).toBe(resetsAt)
    expect(deadline(redeemedAt, { usageMetadata: { source: 'live-session' } })).toBe(resetsAt)
    expect(deadline(redeemedAt, { weekly: { ...weekly, usedPercent: 100 } })).toBe(resetsAt)
    expect(deadline(redeemedAt, { session: null })).toBe(resetsAt)
    expect(deadline(redeemedAt, {}, 'weeklyModel')).toBe(resetsAt)
    expect(deadline(redeemedAt, {}, 'credits')).toBe(resetsAt)
  }
)

it('keeps a stop on several windows held after a redemption', async () => {
  const now = 1_800_000_000_000
  const resetsAt = now + 3_600_000
  const updatedAt = now - 30_000
  const session = { usedPercent: 0, windowMinutes: 300, resetsAt, resetDescription: null }
  const reading: ProviderRateLimits = {
    provider: 'codex',
    session,
    weekly: { ...session, usedPercent: 0, windowMinutes: 10080 },
    updatedAt,
    status: 'ok',
    error: null
  }
  const deadlineOnly = { turnItemId: 'turn', turnEndedAt: now - 120_000, resetsAt }
  const holds = new UsageLimitAccountHolds()
  await holds.attribute(
    SESSION,
    {
      store: { getRecord: () => record() },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => false,
        accountUsage: async () => ({
          scope: 'host',
          account: {
            key: 'login',
            redeemedAt: now - 60_000,
            read: () => reading,
            refresh: () => false
          }
        })
      }
    },
    deadlineOnly,
    now
  )
  const severalWindows = usageLimitFromBlockers([
    { provider: 'codex', scope: 'window', minutes: 300, resetsAt },
    { provider: 'codex', scope: 'window', minutes: 10080, resetsAt }
  ])

  expect(holds.verdict(SESSION, deadlineOnly, now).resetsAt).toBe(updatedAt)
  expect(severalWindows?.window).toBeUndefined()
  expect(holds.verdict(SESSION, { ...deadlineOnly, ...severalWindows }, now).resetsAt).toBe(
    resetsAt
  )
})

it('recovers an Antigravity hold early only when the demand pool window recovers', () => {
  const now = 1_800_000_000_000
  const turnEndedAt = now - 600_000
  const updatedAt = now - 30_000
  const weekReset = now + 5 * 24 * 60 * 60_000
  const fiveHourReset = now + 2 * 60 * 60_000
  const bucket = (
    id: string,
    group: string,
    usedPercent: number,
    windowMinutes: number,
    resetsAt: number
  ) => ({
    id,
    name: `${group} · ${windowMinutes === 300 ? '5h' : 'weekly'}`,
    group,
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  })
  const reading = (buckets: NonNullable<ProviderRateLimits['buckets']>): ProviderRateLimits => ({
    provider: 'antigravity',
    session: buckets.find((b) => b.id === 'gemini-5h') ?? null,
    weekly: buckets.find((b) => b.id === 'gemini-weekly') ?? null,
    buckets,
    updatedAt,
    status: 'ok',
    error: null
  })
  const verdict = (
    model: string | undefined,
    buckets: NonNullable<ProviderRateLimits['buckets']>,
    opts: { resetsAt?: number; chain?: number } = {}
  ) =>
    accountHoldVerdict({
      cut: {
        turnItemId: 'turn',
        resetsAt: opts.resetsAt ?? weekReset,
        turnEndedAt,
        chain: opts.chain ?? 0
      },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: {
        scope: 'host',
        account: {
          key: 'agy-1',
          read: () => reading(buckets),
          refresh: () => false
        }
      },
      hold: { cut: 'turn' },
      demand: recordQuotaDemand({
        provider: 'antigravity',
        ...(model ? { options: { model } } : {})
      }),
      now,
      roomAt: () => undefined
    })

  // Gemini weekly recovered (15%) while 3p-weekly is still exhausted (100%).
  const mixedBuckets = [
    bucket('gemini-5h', 'Gemini', 56, 300, fiveHourReset),
    bucket('gemini-weekly', 'Gemini', 15, 10_080, weekReset),
    bucket('3p-5h', 'Claude / GPT', 35, 300, fiveHourReset),
    bucket('3p-weekly', 'Claude / GPT', 100, 10_080, weekReset)
  ]
  expect(verdict('gemini-4-neon', mixedBuckets)).toMatchObject({
    resetsAt: updatedAt,
    early: 'unnamed'
  })
  // A 3P chat stays held even though Gemini weekly is 15%.
  expect(verdict('claude-sonnet-4-5', mixedBuckets).resetsAt).toBe(weekReset)
  // Unknown model scope never releases early.
  expect(verdict(undefined, mixedBuckets).resetsAt).toBe(weekReset)
  // Unnamed early try stays bounded to chain === 0.
  expect(verdict('gemini-4-neon', mixedBuckets, { chain: 1 }).resetsAt).toBe(weekReset)

  // A 5-hour Gemini stop waits while gemini-5h is above 50% even when gemini-weekly is 15%.
  expect(verdict('gemini-4-neon', mixedBuckets, { resetsAt: fiveHourReset }).resetsAt).toBe(
    fiveHourReset
  )
  // Once gemini-5h drops to <= 50%, the 5-hour stop recovers early.
  const fiveHourRecovered = [
    bucket('gemini-5h', 'Gemini', 40, 300, fiveHourReset),
    bucket('gemini-weekly', 'Gemini', 60, 10_080, weekReset),
    bucket('3p-weekly', 'Claude / GPT', 100, 10_080, weekReset)
  ]
  expect(verdict('gemini-4-neon', fiveHourRecovered, { resetsAt: fiveHourReset }).resetsAt).toBe(
    updatedAt
  )

  // A 3P weekly stop recovers when 3p-weekly drops <= 50%, even while gemini-weekly is 100%.
  const thirdPartyRecovered = [
    bucket('gemini-weekly', 'Gemini', 100, 10_080, weekReset),
    bucket('3p-5h', 'Claude / GPT', 20, 300, fiveHourReset),
    bucket('3p-weekly', 'Claude / GPT', 10, 10_080, weekReset)
  ]
  expect(verdict('claude-sonnet-4-5', thirdPartyRecovered).resetsAt).toBe(updatedAt)
  expect(verdict('gemini-4-neon', thirdPartyRecovered).resetsAt).toBe(weekReset)

  // Missing matching bucket (e.g. dropped after reset) does not release early.
  const missingWeekly = [bucket('gemini-5h', 'Gemini', 10, 300, fiveHourReset)]
  expect(verdict('gemini-4-neon', missingWeekly).resetsAt).toBe(weekReset)

  // Single-pool account matched by group name (no bucket id).
  const singlePool = [
    {
      name: 'Gemini',
      group: 'Gemini',
      usedPercent: 15,
      windowMinutes: 10_080,
      resetsAt: weekReset,
      resetDescription: null
    }
  ]
  expect(verdict('gemini-4-neon', singlePool).resetsAt).toBe(updatedAt)
  expect(verdict('claude-sonnet-4-5', singlePool).resetsAt).toBe(weekReset)
})

it('wires host Antigravity usage readings into usageLimitAccountSources with account isolation', async () => {
  let readingSource: { home: string; provenance: string } | null = {
    home: 'antigravity:host',
    provenance: 'g:1:host:account:acc-1'
  }
  let limits: ProviderRateLimits | null = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets: [],
    updatedAt: 1_800_000_000_000,
    error: null,
    status: 'ok',
    usageMetadata: { account: { id: 'acc-1', email: 'a@example.com' } }
  }
  let selected: string | null = 'acc-1'
  let settings: { antigravityChatAuth?: { method: 'oauth-personal' | 'gemini-api-key' } } = {}
  const requested: string[] = []
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: (provider) => (provider === 'antigravity' ? readingSource : null),
      usageReading: (provider) => (provider === 'antigravity' ? limits : null),
      requestUsageReading: (provider) => {
        requested.push(provider)
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    antigravitySelection: () => selected
  })
  const hostHome = { variable: 'GEMINI_HOME' as const, path: '/tmp/user/.gemini' }
  const nonHostHome = { variable: 'GEMINI_HOME' as const, path: '/tmp/user/other-home' }

  expect(await sources.accountUsage('antigravity', nonHostHome)).toBeUndefined()

  // Matching saved account exposes the live reading and refreshes via RateLimitService.
  const matched = await sources.accountUsage('antigravity', hostHome)
  expect(matched?.account?.read()).toBe(limits)
  expect(matched?.account?.refresh(60_000)).toBe(true)
  expect(requested).toEqual(['antigravity'])

  // Changing readingSource invalidates both the witness and prior read() closure.
  const w1 = sources.accountWitness('antigravity')
  readingSource = { home: 'antigravity:host', provenance: 'g:2:host:account:acc-2' }
  expect(sources.accountWitness('antigravity')).not.toBe(w1)
  expect(matched?.account?.read()).toBeNull()

  // Mismatched saved account or unknown/stuck selection (null) withholds the reading.
  limits = { ...limits, usageMetadata: { account: { id: 'acc-2', email: 'b@example.com' } } }
  expect((await sources.accountUsage('antigravity', hostHome))?.account).toBeUndefined()
  selected = null
  expect((await sources.accountUsage('antigravity', hostHome))?.account).toBeUndefined()

  // Direct login (empty string selection) accepts only ownerless readings.
  selected = ''
  expect((await sources.accountUsage('antigravity', hostHome))?.account).toBeUndefined()
  limits = { ...limits, usageMetadata: {} }
  expect((await sources.accountUsage('antigravity', hostHome))?.account?.read()).toBe(limits)

  // Missing readingSource falls back to bootstrap.
  readingSource = null
  const boot = await sources.accountUsage('antigravity', hostHome)
  expect(boot?.account).toBeUndefined()
  expect(boot?.bootstrap?.()).toBe(true)

  // API key / non-Google chat auth is marked non-subscription.
  settings = { antigravityChatAuth: { method: 'gemini-api-key' } }
  expect(await sources.accountUsage('antigravity', hostHome)).toMatchObject({
    nonSubscription: true
  })
})
