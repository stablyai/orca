import { expect, it } from 'vitest'
import { usageLimitFromBlockers } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { usageLimitContinueReadiness } from './structured-agent-session-usage-limit-disposition'
import {
  accountHoldVerdict,
  recordQuotaDemand,
  type UsageLimitAccountHold
} from './structured-agent-session-usage-limit-account-verdict'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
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

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const STOPPED_AT = 1_800_000_000_000
const usageWindow = (usedPercent: number, windowMinutes: number, resetsAt: number) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

type EarlyCase = {
  name: string
  wait: number
  fiveHour: number | null
  weekly: number | null
  continues: boolean
  chain?: number
  window?: 'weekly'
  readAfter?: number
  checkedAfter?: number
  reading?: Partial<ProviderRateLimits>
}
const longStop = { wait: 4 * DAY, fiveHour: 0, weekly: 0, continues: false }
it.each<EarlyCase>([
  { ...longStop, name: 'long stop, week at 50', weekly: 50, continues: true },
  { ...longStop, name: 'long stop, week at 51', weekly: 51 },
  { ...longStop, name: 'long stop, week at 99', weekly: 99 },
  { ...longStop, name: 'long stop, 5 hours busy', fiveHour: 60, weekly: 10, continues: true },
  { ...longStop, name: 'long stop, 5 hours spent', fiveHour: 100, weekly: 10 },
  { name: 'short stop at 50', wait: 2 * HOUR, fiveHour: 50, weekly: 10, continues: true },
  { name: 'short stop at 51', wait: 2 * HOUR, fiveHour: 51, weekly: 10, continues: false },
  { name: 'short stop, week busy', wait: 2 * HOUR, fiveHour: 0, weekly: 60, continues: true },
  { name: 'short stop, week spent', wait: 2 * HOUR, fiveHour: 0, weekly: 100, continues: false },
  { name: 'only a week at 40', wait: 2 * HOUR, fiveHour: null, weekly: 40, continues: true },
  { name: 'only a week at 60', wait: 2 * HOUR, fiveHour: null, weekly: 60, continues: false },
  { ...longStop, name: 'long stop, no weekly meter', weekly: null },
  {
    name: 'named week at 60, 2 hours left',
    window: 'weekly',
    wait: 2 * HOUR,
    fiveHour: 0,
    weekly: 60,
    continues: false
  },
  {
    name: 'named week at 40, 2 hours left',
    window: 'weekly',
    wait: 2 * HOUR,
    fiveHour: 60,
    weekly: 40,
    continues: true
  },
  { ...longStop, name: 'refused once', chain: 1 },
  { ...longStop, name: 'reading at the stop', readAfter: 0 },
  { ...longStop, name: 'reading over a day old', checkedAfter: 25 * HOUR },
  {
    ...longStop,
    name: 'live reading',
    reading: { usageMetadata: { source: 'live-session' } }
  },
  { ...longStop, name: 'failed reading', reading: { status: 'error' } }
])('continues early alike for every agent: $name', (row) => {
  const now = STOPPED_AT + (row.checkedAfter ?? 5 * MINUTE)
  const session = row.fiveHour === null ? null : usageWindow(row.fiveHour, 300, now + 2 * HOUR)
  const weekly = row.weekly === null ? null : usageWindow(row.weekly, 10_080, now + 4 * DAY)
  const early = (provider: 'claude' | 'codex' | 'antigravity') => {
    const agy = provider === 'antigravity'
    const reading: ProviderRateLimits = {
      provider,
      status: 'ok',
      error: null,
      updatedAt: STOPPED_AT + (row.readAfter ?? 4 * MINUTE),
      session: agy ? null : session,
      weekly: agy ? null : weekly,
      ...(agy && {
        buckets: [
          ...(session ? [{ ...session, id: 'gemini-5h', name: 'Gemini' }] : []),
          ...(weekly ? [{ ...weekly, id: 'gemini-weekly', name: 'Gemini' }] : []),
          { ...usageWindow(100, 10_080, now + DAY), id: '3p-weekly', name: 'Third-party' }
        ]
      }),
      ...row.reading
    }
    return accountHoldVerdict({
      cut: {
        turnItemId: 'turn',
        turnEndedAt: STOPPED_AT,
        resetsAt: STOPPED_AT + row.wait,
        chain: row.chain ?? 0,
        window: row.window
      },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: agy
        ? { scope: 'a', earlyReading: () => reading }
        : { scope: 'a', account: { key: 'a', read: () => reading, refresh: () => false } },
      hold: { cut: 'turn' },
      demand: recordQuotaDemand({ provider }, agy ? 'gemini' : undefined),
      now,
      roomAt: () => undefined
    }).early
  }
  const expected = row.continues ? 'unnamed' : undefined
  const named = row.continues && row.window ? 'named' : expected
  expect({
    claude: early('claude'),
    codex: early('codex'),
    antigravity: early('antigravity')
  }).toEqual({ claude: named, codex: named, antigravity: expected })
})

it.each([
  { stopped: 'gemini-2.5-pro', picked: undefined, gemini: 10, other: 100, ready: true },
  { stopped: 'gemini-2.5-pro', picked: 'gemini-3-flash', gemini: 10, other: 100, ready: true },
  { stopped: 'gemini-2.5-pro', picked: 'claude-sonnet-4', gemini: 10, other: 100, ready: false },
  { stopped: 'gemini-2.5-pro', picked: 'claude-sonnet-4', gemini: 10, other: 60, ready: true },
  { stopped: 'claude-sonnet-4', picked: 'gemini-2.5-pro', gemini: 100, other: 10, ready: false }
])(
  'checks the Antigravity model picked after the stop: $stopped then $picked, $gemini and $other used',
  async ({ stopped, picked, gemini, other, ready }) => {
    const now = STOPPED_AT + 2 * MINUTE
    const resetsAt = STOPPED_AT + 4 * DAY
    const home = { variable: 'GEMINI_HOME', path: '/homes/a' }
    const chat = agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'antigravity',
      location: { executionHostId: 'local' },
      accountHome: home,
      ...(picked && {
        options: { model: picked },
        lastModelPick: {
          fromModel: stopped,
          toModel: picked,
          changedBy: { at: STOPPED_AT + 1 }
        }
      }),
      launchedAccount: { accountId: 'a', accountHome: home, route: 'managed', fence: 1 },
      providerHandleChain: [
        {
          linkId: SESSION,
          origin: 'created',
          mintedAtFence: 1,
          observedAt: STOPPED_AT,
          handle: {
            agent: 'antigravity',
            transport: 'acp',
            nativeId: SESSION,
            resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: stopped })
          }
        }
      ]
    })
    const reading: ProviderRateLimits = {
      provider: 'antigravity',
      status: 'ok',
      error: null,
      updatedAt: STOPPED_AT + MINUTE,
      session: null,
      weekly: null,
      buckets: [
        { ...usageWindow(gemini, 10_080, resetsAt), id: 'gemini-weekly', name: 'Gemini' },
        { ...usageWindow(other, 10_080, resetsAt), id: '3p-weekly', name: 'Third-party' }
      ]
    }
    const cut = { turnItemId: 'turn', turnEndedAt: STOPPED_AT, resetsAt, chain: 0, fence: 1 }
    const holds = new UsageLimitAccountHolds()
    const store = { getRecord: () => chat }
    await holds.attribute(
      SESSION,
      {
        store,
        usageLimitAutoContinue: {
          isEnabled: () => true,
          subscribe: () => () => {},
          isWorkspaceAsleep: () => false,
          launchAccountId: () => 'a',
          savedAntigravityUsage: () => reading
        }
      },
      cut,
      now
    )
    expect(holds.ready(SESSION, cut, now)).toBe(ready)
    expect(
      usageLimitContinueReadiness(store, holds, new Map(), SESSION, cut, now) === 'ready'
    ).toBe(ready)
  }
)

it('latches same-account room across drift, errors, missing reads and age until spent', () => {
  const resetsAt = STOPPED_AT + 6 * DAY
  const limit = usageLimitFromBlockers([
    { provider: 'codex', scope: 'window', minutes: 10080, resetsAt },
    { provider: 'codex', scope: 'credits' }
  ])
  expect(limit?.window).toBe('weekly')
  const cut = { turnItemId: 'turn', turnEndedAt: STOPPED_AT, resetsAt, window: limit?.window }
  const hold: UsageLimitAccountHold = { cut: 'turn' }
  const demand = recordQuotaDemand({ provider: 'codex' })
  const check = (reading: ProviderRateLimits | null, now: number, hasAccount = true) =>
    accountHoldVerdict({
      cut,
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: hasAccount
        ? { scope: 'a', account: { key: 'a', read: () => reading, refresh: () => false } }
        : { scope: 'a' },
      hold,
      demand,
      now,
      roomAt: () => undefined
    })
  const makeReading = (
    updatedAt: number,
    weeklyUsed: number,
    overrides?: Partial<ProviderRateLimits>
  ): ProviderRateLimits => ({
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt,
    session: null,
    weekly: usageWindow(weeklyUsed, 10_080, resetsAt),
    ...overrides
  })

  const t1 = STOPPED_AT + 5 * MINUTE
  const latched = { resetsAt: t1, early: 'named' }
  expect(check(makeReading(t1, 6), t1 + MINUTE)).toMatchObject(latched)
  // Keep the first latched roomAt across newer room, 51-99%, errors, missing reads and age.
  expect(check(makeReading(t1 + 2 * MINUTE, 12), t1 + 3 * MINUTE)).toMatchObject(latched)
  expect(check(makeReading(t1 + 4 * MINUTE, 55), t1 + 5 * MINUTE)).toMatchObject(latched)
  const errRead = makeReading(t1 + 6 * MINUTE, 55, { status: 'error', error: 'timeout' })
  expect(check(errRead, t1 + 7 * MINUTE).resetsAt).toBe(t1)
  expect(check(null, t1 + 8 * MINUTE).resetsAt).toBe(t1)
  expect(check(null, t1 + 9 * MINUTE, false).resetsAt).toBe(t1)
  expect(check(makeReading(t1 + 4 * MINUTE, 55), t1 + 25 * HOUR).resetsAt).toBe(t1)
  // Stale, hydrated, and live-session spent readings do not clear the latch.
  expect(check(makeReading(t1, 100), t1 + 10 * MINUTE).resetsAt).toBe(t1)
  const hydrated = makeReading(t1 + 11 * MINUTE, 100, { usageMetadata: { hydrated: true } })
  expect(check(hydrated, t1 + 12 * MINUTE).resetsAt).toBe(t1)
  const live = makeReading(t1 + 13 * MINUTE, 100, { usageMetadata: { source: 'live-session' } })
  expect(check(live, t1 + 14 * MINUTE).resetsAt).toBe(t1)
  // A fresh ok reading strictly newer than roomAt showing a spent window releases the latch.
  const cleared = check(makeReading(t1 + 15 * MINUTE, 100), t1 + 16 * MINUTE)
  expect(cleared.resetsAt).toBe(resetsAt)
  expect(cleared.early).toBeUndefined()
  expect(hold.roomAt).toBeUndefined()
})

it('rejects elapsed-spent same-account reads, hydrated Antigravity and pure credits', () => {
  const resetsAt = STOPPED_AT + 6 * DAY
  const readAt = STOPPED_AT + 5 * MINUTE
  const now = STOPPED_AT + 20 * MINUTE
  const elapsedSpent: ProviderRateLimits = {
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt: readAt,
    session: usageWindow(100, 300, now - MINUTE),
    weekly: usageWindow(6, 10_080, resetsAt)
  }
  const verdict = (moved: boolean, reading: ProviderRateLimits, window?: 'weekly' | 'credits') =>
    accountHoldVerdict({
      cut: { turnItemId: 'turn', turnEndedAt: STOPPED_AT, resetsAt, window },
      movedCut: moved,
      awaitingRoom: false,
      relaunched: false,
      scope: { scope: 'a', account: { key: 'a', read: () => reading, refresh: () => false } },
      hold: { cut: 'turn' },
      demand: recordQuotaDemand({ provider: 'codex' }),
      now,
      roomAt: () => undefined
    })

  // Same-account cut stays held when an elapsed 100% window was stripped without a fresh poll.
  expect(verdict(false, elapsedSpent, 'weekly').resetsAt).toBe(resetsAt)
  // Moved cuts are outside the same-account elapsed-spent guard.
  expect(verdict(true, elapsedSpent, 'weekly').resetsAt).toBe(readAt)
  // Pure credits cuts never clear from percentage buckets alone; non-spent elapsed windows do.
  const open = { ...elapsedSpent, session: usageWindow(10, 300, now - MINUTE) }
  expect(verdict(false, open, 'credits').resetsAt).toBe(resetsAt)
  expect(verdict(false, open, 'weekly').resetsAt).toBe(readAt)

  // Hydrated Antigravity readings never recover a group.
  const agyHydrated: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'ok',
    error: null,
    updatedAt: readAt,
    session: null,
    weekly: null,
    usageMetadata: { hydrated: true },
    buckets: [{ ...usageWindow(10, 10_080, resetsAt), id: 'gemini-weekly', name: 'Gemini' }]
  }
  const agyVerdict = accountHoldVerdict({
    cut: { turnItemId: 'turn', turnEndedAt: STOPPED_AT, resetsAt, chain: 0 },
    movedCut: false,
    awaitingRoom: false,
    relaunched: false,
    scope: { scope: 'a', earlyReading: () => agyHydrated },
    hold: { cut: 'turn' },
    demand: recordQuotaDemand({ provider: 'antigravity' }, 'gemini'),
    now,
    roomAt: () => undefined
  })
  expect(agyVerdict.resetsAt).toBe(resetsAt)
  expect(agyVerdict.early).toBeUndefined()
})
