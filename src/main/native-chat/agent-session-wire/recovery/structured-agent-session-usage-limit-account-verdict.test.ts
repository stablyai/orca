import { expect, it } from 'vitest'
import { usageLimitFromBlockers } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from '../../../antigravity/login/agy-direct-login-revision'
import { usageLimitAccountSources } from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  accountHoldReadiness,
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
    resetsAt: number | null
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
    opts: {
      resetsAt?: number
      chain?: number
      window?: 'session' | 'weekly'
      moved?: boolean
      current?: string
    } = {}
  ) =>
    accountHoldVerdict({
      cut: {
        turnItemId: 'turn',
        ...(model ? { launchModel: model } : {}),
        resetsAt: opts.resetsAt ?? weekReset,
        turnEndedAt,
        chain: opts.chain ?? 0,
        ...(opts.window ? { window: opts.window } : {})
      },
      movedCut: opts.moved ?? false,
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
        options: { model: opts.current ?? model }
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
  const current = 'gemini-2.5-pro'
  expect(verdict(undefined, mixedBuckets, { current, moved: true }).resetsAt).toBe(updatedAt)
  expect(verdict('claude-sonnet-4-5', mixedBuckets, { current, moved: true }).resetsAt).toBe(
    updatedAt
  )
  expect(verdict('gemini-4-neon', mixedBuckets, { current }).early).toBe('unnamed')
  expect(verdict('gemini-4-neon', mixedBuckets, { current: 'claude-sonnet-4-5' }).resetsAt).toBe(
    weekReset
  )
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

  // A weekly stop whose reset is <= 5h away must NOT be misclassified as a session stop.
  const fourHourReset = now + 4 * 60 * 60_000
  const weeklyNearResetStillHigh = [
    bucket('gemini-5h', 'Gemini', 20, 300, fourHourReset),
    bucket('gemini-weekly', 'Gemini', 80, 10_080, fiveHourReset)
  ]
  const nearResetHold = verdict('gemini-4-neon', weeklyNearResetStillHigh, {
    resetsAt: fiveHourReset
  })
  expect(nearResetHold.resetsAt).toBe(fiveHourReset)
  expect(
    accountHoldReadiness({
      hold: nearResetHold,
      record: undefined,
      scope: undefined,
      now,
      notBefore: 0,
      movedFree: false
    })
  ).toBe('reading_spent')

  // Conversely, when the weekly bucket matching the 2h reset drops <= 50%, it recovers even if 5h is 56%.
  const weeklyNearResetRecovered = [
    bucket('gemini-5h', 'Gemini', 56, 300, fourHourReset),
    bucket('gemini-weekly', 'Gemini', 15, 10_080, fiveHourReset)
  ]
  expect(
    verdict('gemini-4-neon', weeklyNearResetRecovered, { resetsAt: fiveHourReset }).resetsAt
  ).toBe(updatedAt)

  // When both 5h and weekly buckets share the same reset timestamp, both must recover.
  const sharedReset = [
    bucket('gemini-5h', 'Gemini', 20, 300, fiveHourReset),
    bucket('gemini-weekly', 'Gemini', 80, 10_080, fiveHourReset)
  ]
  expect(verdict('gemini-4-neon', sharedReset, { resetsAt: fiveHourReset }).resetsAt).toBe(
    fiveHourReset
  )

  // Without matching bucket reset metadata, a <= 5h deadline never guesses 'session'.
  const unmatchedReset = [
    bucket('gemini-5h', 'Gemini', 20, 300, fourHourReset),
    bucket('gemini-weekly', 'Gemini', 80, 10_080, weekReset)
  ]
  expect(verdict('gemini-4-neon', unmatchedReset, { resetsAt: fiveHourReset }).resetsAt).toBe(
    fiveHourReset
  )

  // Explicit window metadata is honored even when reset is <= 5h away.
  expect(
    verdict('gemini-4-neon', weeklyNearResetStillHigh, {
      resetsAt: fiveHourReset,
      window: 'weekly'
    }).resetsAt
  ).toBe(fiveHourReset)
  expect(
    verdict('gemini-4-neon', weeklyNearResetRecovered, {
      resetsAt: fiveHourReset,
      window: 'weekly'
    }).resetsAt
  ).toBe(updatedAt)

  // A stop > 5h after turnEndedAt is weekly; a 5h bucket within reset tolerance cannot release it.
  const fiveHoursAfterTurn = turnEndedAt + 300 * 60_000
  const justPastFiveHours = turnEndedAt + 302 * 60_000
  const weeklyUnstampedHighNearBoundary = [
    bucket('gemini-5h', 'Gemini', 20, 300, fiveHoursAfterTurn),
    bucket('gemini-weekly', 'Gemini', 80, 10_080, null)
  ]
  expect(
    verdict('gemini-4-neon', weeklyUnstampedHighNearBoundary, {
      resetsAt: justPastFiveHours
    }).resetsAt
  ).toBe(justPastFiveHours)

  // Once the unstamped weekly bucket itself recovers <= 50%, the > 5h stop releases early.
  const weeklyUnstampedRecoveredNearBoundary = [
    bucket('gemini-5h', 'Gemini', 20, 300, fiveHoursAfterTurn),
    bucket('gemini-weekly', 'Gemini', 40, 10_080, null)
  ]
  expect(
    verdict('gemini-4-neon', weeklyUnstampedRecoveredNearBoundary, {
      resetsAt: justPastFiveHours
    }).resetsAt
  ).toBe(updatedAt)

  // A matching weekly bucket > 5h after turnEndedAt recovers even if the 5h bucket near 5h is high.
  const weeklyMatchedRecoveredNearBoundary = [
    bucket('gemini-5h', 'Gemini', 80, 300, fiveHoursAfterTurn),
    bucket('gemini-weekly', 'Gemini', 15, 10_080, justPastFiveHours)
  ]
  expect(
    verdict('gemini-4-neon', weeklyMatchedRecoveredNearBoundary, {
      resetsAt: justPastFiveHours
    }).resetsAt
  ).toBe(updatedAt)

  // When the weekly bucket is absent, a low 5h bucket within tolerance still cannot release a > 5h stop.
  const sessionOnlyNearBoundary = [bucket('gemini-5h', 'Gemini', 20, 300, fiveHoursAfterTurn)]
  expect(
    verdict('gemini-4-neon', sessionOnlyNearBoundary, {
      resetsAt: justPastFiveHours
    }).resetsAt
  ).toBe(justPastFiveHours)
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

  // Matching saved account exposes the live memory-only reading without refresh or bootstrap.
  const matched = await sources.accountUsage('antigravity', hostHome)
  expect(matched?.account?.read()).toBe(limits)
  expect(matched?.account?.refresh).toBeUndefined()
  expect(matched?.bootstrap).toBeUndefined()
  expect(requested).toEqual([])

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
  limits = { ...limits, usageMetadata: { authProvenance: 'host:direct-rev:0' } }
  const directBefore = await sources.accountUsage('antigravity', hostHome)
  expect(directBefore?.account?.read()).toBe(limits)
  expect(directBefore?.account?.refresh).toBeUndefined()

  // External direct-login change invalidates A's cached ownerless reading for both existing and
  // newly constructed closures until a reading fetched under the new revision arrives.
  try {
    noteAgyDirectLoginChanged()
    expect(directBefore?.account?.read()).toBeNull()
    expect((await sources.accountUsage('antigravity', hostHome))?.account).toBeUndefined()

    // Unstamped ownerless readings are also rejected once a direct-login transition has occurred.
    limits = { ...limits, usageMetadata: {} }
    expect((await sources.accountUsage('antigravity', hostHome))?.account).toBeUndefined()

    // A fresh reading stamped with the new direct-login revision is accepted.
    limits = { ...limits, usageMetadata: { authProvenance: 'host:direct-rev:1' } }
    const directAfter = await sources.accountUsage('antigravity', hostHome)
    expect(directAfter?.account?.read()).toBe(limits)

    // Another transition (B -> C) invalidates B's reading as well.
    noteAgyDirectLoginChanged()
    expect(directAfter?.account?.read()).toBeNull()
    expect((await sources.accountUsage('antigravity', hostHome))?.account).toBeUndefined()
  } finally {
    resetAgyDirectLoginRevisionForTesting()
  }

  // Missing readingSource exposes neither account nor bootstrap (memory-only, no extra reads).
  readingSource = null
  const missing = await sources.accountUsage('antigravity', hostHome)
  expect(missing?.account).toBeUndefined()
  expect(missing?.bootstrap).toBeUndefined()
  expect(requested).toEqual([])

  // API key / non-Google chat auth is marked non-subscription.
  settings = { antigravityChatAuth: { method: 'gemini-api-key' } }
  expect(await sources.accountUsage('antigravity', hostHome)).toMatchObject({
    nonSubscription: true
  })
})
