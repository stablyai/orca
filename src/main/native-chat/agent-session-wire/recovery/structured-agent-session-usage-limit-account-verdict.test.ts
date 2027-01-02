import { expect, it } from 'vitest'
import { usageLimitFromBlockers } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { usageLimitContinueReadiness } from './structured-agent-session-usage-limit-disposition'
import {
  accountHoldReadiness,
  accountHoldVerdict,
  recordQuotaDemand,
  usageLimitBlockStartedAt
} from './structured-agent-session-usage-limit-account-verdict'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { SESSION } from './testing/structured-agent-session-restart-resume.test-fixture'

it('handles a Claude Fable week stop and keeps unmetered limits waiting for their date', () => {
  const now = 1_800_000_000_000
  const resetsAt = now + 3_600_000
  const turnEndedAt = now - 120_000
  const updatedAt = now - 30_000
  const session = { usedPercent: 0, windowMinutes: 300, resetsAt, resetDescription: null }
  const weekly = { ...session, usedPercent: 60, windowMinutes: 10_080 }
  const fable = usageLimitFromBlockers([{ provider: 'claude', scope: 'fableWeekly', resetsAt }])!
  const ordinary = usageLimitFromBlockers([
    { provider: 'claude', scope: 'ordinaryWeekly', resetsAt }
  ])!
  const verdict = (
    cutExtra: Partial<Parameters<typeof accountHoldVerdict>[0]['cut']>,
    readingExtra?: Partial<ProviderRateLimits>,
    model?: string
  ) =>
    accountHoldVerdict({
      cut: { turnItemId: 'turn', resetsAt, turnEndedAt, ...cutExtra },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: {
        scope: 'host',
        account: {
          key: 'login',
          read: () => ({
            provider: 'claude',
            session,
            weekly,
            fableWeekly: { ...weekly, usedPercent: 60 },
            updatedAt,
            status: 'ok',
            error: null,
            ...readingExtra
          }),
          refresh: () => false
        }
      },
      hold: { cut: 'turn' },
      demand: recordQuotaDemand({ provider: 'claude', options: model ? { model } : undefined }),
      now,
      roomAt: () => undefined
    })

  // Fable week at 60% goes on; 100% or absent Fable meter waits.
  expect(verdict(fable, undefined, 'claude-fable')).toMatchObject({
    resetsAt: updatedAt,
    early: 'named'
  })
  expect(verdict(fable)).toMatchObject({ resetsAt: updatedAt, early: 'named' })
  expect(verdict(fable, { fableWeekly: { ...weekly, usedPercent: 100 } }).resetsAt).toBe(resetsAt)
  expect(verdict(fable, { fableWeekly: null }).resetsAt).toBe(resetsAt)
  // Unmetered limits always wait for their date.
  expect(verdict(ordinary).resetsAt).toBe(resetsAt)
  expect(verdict({ window: 'weeklyModel' }).resetsAt).toBe(resetsAt)
  expect(verdict({ window: 'credits' }).resetsAt).toBe(resetsAt)
})

it('allows at most two early tries per block and keeps the date try and later blocks', () => {
  const now = 1_800_000_000_000
  const resetsAt = now + 4 * DAY
  const turnEndedAt = now - 60_000
  const updatedAt = now - 30_000
  const launchAccount = {
    fence: 1,
    route: 'managed' as const,
    accountId: 'a',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/a' }
  }
  const reading: ProviderRateLimits = {
    provider: 'claude',
    session: usageWindow(0, 300, now + 2 * HOUR),
    weekly: usageWindow(60, 10_080, resetsAt),
    updatedAt,
    status: 'ok',
    error: null
  }
  const check = (
    chain: number,
    refused: NonNullable<Parameters<typeof accountHoldVerdict>[0]['cut']['refused']>
  ) =>
    accountHoldVerdict({
      cut: { turnItemId: 'turn', resetsAt, turnEndedAt, chain, launchAccount, refused },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: {
        scope: 'host',
        account: { key: 'a', read: () => reading, refresh: () => false }
      },
      hold: { cut: 'turn' },
      demand: recordQuotaDemand({ provider: 'claude' }),
      now,
      roomAt: () => undefined
    })

  // One earlier refusal in the same block still permits the second early try.
  expect(check(1, [{ id: 'a', turnEndedAt: turnEndedAt - 60_000, resetsAt }]).resetsAt).toBe(
    updatedAt
  )
  // Two earlier refusals in the same block wait for the date.
  expect(
    check(2, [
      { id: 'a', turnEndedAt: turnEndedAt - 60_000, resetsAt },
      { id: 'a', turnEndedAt: turnEndedAt - 120_000, resetsAt }
    ]).resetsAt
  ).toBe(resetsAt)
  // Earlier refusals whose own reset already passed start a new block with fresh early tries.
  expect(
    check(3, [
      { id: 'a', turnEndedAt: turnEndedAt - 2 * HOUR, resetsAt: turnEndedAt - MINUTE },
      { id: 'a', turnEndedAt: turnEndedAt - 3 * HOUR, resetsAt: turnEndedAt - MINUTE },
      { id: 'a', turnEndedAt: turnEndedAt - 4 * HOUR, resetsAt: turnEndedAt - MINUTE }
    ]).resetsAt
  ).toBe(updatedAt)
  // Chain 4 always reserves the final automatic continue for the reset date.
  expect(
    check(4, [{ id: 'a', turnEndedAt: turnEndedAt - 2 * HOUR, resetsAt: turnEndedAt - MINUTE }])
      .resetsAt
  ).toBe(resetsAt)
})

it('guards partial legacy history, manual-pick start, and recheck requests', () => {
  const now = 1_800_000_000_000
  const turnEndedAt = now - 90_000
  const resetsAt = now + HOUR
  const prev = { turnEndedAt: turnEndedAt - 60_000, resetsAt, id: 'a' }
  const launchAccount = {
    route: 'managed' as const,
    accountId: 'a',
    fence: 3,
    accountHome: { variable: 'CODEX_HOME' as const, path: '/a' }
  }
  const run = (
    provider: 'codex' | 'claude',
    chain: number,
    refused: NonNullable<Parameters<typeof accountHoldVerdict>[0]['cut']['refused']>,
    updatedAt = now - 30_000,
    usedPercent = 60
  ) => {
    let requests = 0
    const cut = { chain, turnItemId: 't', turnEndedAt, resetsAt, launchAccount, refused }
    const scope = {
      scope: 'host',
      account: {
        key: 'a',
        refresh: () => {
          requests++
          return true
        },
        read: () => ({
          provider,
          status: 'ok' as const,
          error: null,
          updatedAt,
          session: null,
          weekly: usageWindow(usedPercent, 10_080, resetsAt)
        })
      }
    }
    const record = { cut: 't' }
    const hold = accountHoldVerdict({
      cut,
      scope,
      hold: record,
      now,
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      roomAt: () => undefined,
      demand: recordQuotaDemand({ provider })
    })
    const status = accountHoldReadiness({
      hold,
      record,
      scope,
      now,
      sweep: { retryAt: 0 },
      movedFree: false
    })
    return { status, requests, start: usageLimitBlockStartedAt(cut) }
  }

  // Finding 2: partial legacy refused history cannot permit a third early Continue.
  expect(run('codex', 2, [prev]).status).toBe('reading_spent')
  // Finding 3 & R1: recheck matches main's exact population (Codex chain-1 named window <= 50% only).
  expect(run('codex', 1, [prev], turnEndedAt - 30_000, 50).requests).toBe(0)
  expect(run('claude', 1, [{ ...prev, window: 'weekly' }], turnEndedAt - 30_000, 50).requests).toBe(
    0
  )
  for (const [percent, expected] of [
    [50, 1],
    [51, 0],
    [60, 0],
    [99, 0],
    [100, 0]
  ] as const) {
    expect(
      run('codex', 1, [{ ...prev, window: 'weekly' }], turnEndedAt - 30_000, percent).requests,
      `codex recheck at ${percent}%`
    ).toBe(expected)
  }
  // Finding 4: missing launch data on a predecessor cannot move block start past a pick floor.
  expect(run('codex', 1, []).start).toBeLessThanOrEqual(turnEndedAt - 40_000)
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
  { ...longStop, name: 'long stop, week at 60 after upgrade', weekly: 60, continues: true },
  { ...longStop, name: 'long stop, week at 99', weekly: 99, continues: true },
  { ...longStop, name: 'long stop, week at 100', weekly: 100 },
  { ...longStop, name: 'long stop, 5 hours busy', fiveHour: 60, weekly: 10, continues: true },
  { ...longStop, name: 'long stop, 5 hours spent', fiveHour: 100, weekly: 10 },
  { name: 'short stop at 60', wait: 2 * HOUR, fiveHour: 60, weekly: 10, continues: true },
  { name: 'short stop at 100', wait: 2 * HOUR, fiveHour: 100, weekly: 10, continues: false },
  { name: 'short stop, week busy', wait: 2 * HOUR, fiveHour: 0, weekly: 99, continues: true },
  { name: 'short stop, week spent', wait: 2 * HOUR, fiveHour: 0, weekly: 100, continues: false },
  { name: 'only a week at 60', wait: 2 * HOUR, fiveHour: null, weekly: 60, continues: true },
  { name: 'only a week at 100', wait: 2 * HOUR, fiveHour: null, weekly: 100, continues: false },
  { ...longStop, name: 'no current meters', fiveHour: null, weekly: null },
  {
    name: 'named week at 60, 2 hours left',
    window: 'weekly',
    wait: 2 * HOUR,
    fiveHour: 0,
    weekly: 60,
    continues: true
  },
  {
    name: 'named week at 100, 2 hours left',
    window: 'weekly',
    wait: 2 * HOUR,
    fiveHour: 0,
    weekly: 100,
    continues: false
  },
  { ...longStop, name: 'refused once allows second early try', chain: 1, continues: true },
  { ...longStop, name: 'refused twice waits for date', chain: 2 },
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
  const expected = row.continues ? (row.window ? 'named' : 'unnamed') : undefined
  expect({
    claude: early('claude'),
    codex: early('codex'),
    antigravity: early('antigravity')
  }).toEqual({ claude: expected, codex: expected, antigravity: expected })
})

it('continues Antigravity early after switching away and back by hand', async () => {
  const now = STOPPED_AT + 5 * MINUTE
  const resetsAt = STOPPED_AT + 4 * DAY
  const home = { variable: 'GEMINI_HOME', path: '/homes/a' }
  const chat = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'antigravity',
    location: { executionHostId: 'local' },
    accountHome: home,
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
          resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-2.5-pro' })
        }
      }
    ]
  })
  const cut = {
    turnItemId: 'turn',
    turnEndedAt: STOPPED_AT,
    resetsAt,
    window: 'weekly' as const,
    chain: 0,
    fence: 1
  }
  let selected = 'b'
  let usedPercent = 60
  const holds = new UsageLimitAccountHolds()
  const host = {
    store: { getRecord: () => chat },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      subscribe: () => () => {},
      isWorkspaceAsleep: () => false,
      launchAccountId: () => selected,
      automaticSwitchAdapters: new Map([
        [
          'antigravity' as const,
          {
            provider: 'antigravity' as const,
            label: 'Antigravity',
            // Switching away and back sets the manual floor past the stop.
            after: () => STOPPED_AT + 2 * MINUTE,
            idle: () => true,
            stateKey: () => '',
            switch: async () => undefined
          }
        ]
      ]),
      savedAntigravityUsage: () => ({
        provider: 'antigravity' as const,
        status: 'ok' as const,
        error: null,
        updatedAt: STOPPED_AT + 3 * MINUTE,
        session: null,
        weekly: null,
        buckets: [
          { ...usageWindow(usedPercent, 10_080, resetsAt), id: 'gemini-weekly', name: 'Gemini' }
        ]
      })
    }
  }
  await holds.attribute(SESSION, host, cut, STOPPED_AT + MINUTE)
  selected = 'a'
  await holds.attribute(SESSION, host, cut, now)
  expect(holds.ready(SESSION, cut, now)).toBe(true)
  usedPercent = 100
  expect(holds.ready(SESSION, cut, now)).toBe(false)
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

it('continues early when Claude extra usage or Codex credits carry turns, except on exhausted-credits stops', () => {
  const now = STOPPED_AT + 5 * MINUTE
  const resetsAt = STOPPED_AT + 2 * HOUR
  const check = (
    provider: 'claude' | 'codex',
    extraUsage: ProviderRateLimits['extraUsage'],
    cutExtra?: Partial<Parameters<typeof accountHoldVerdict>[0]['cut']>
  ) =>
    accountHoldVerdict({
      cut: {
        turnItemId: 'turn',
        turnEndedAt: STOPPED_AT,
        resetsAt,
        window: 'session',
        ...cutExtra
      },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: {
        scope: 'host',
        account: {
          key: 'a',
          refresh: () => false,
          read: () => ({
            provider,
            status: 'ok',
            error: null,
            updatedAt: STOPPED_AT + 4 * MINUTE,
            session: usageWindow(30, 300, resetsAt),
            weekly: usageWindow(100, 10_080, STOPPED_AT + 4 * DAY),
            extraUsage
          })
        }
      },
      hold: { cut: 'turn' },
      demand: recordQuotaDemand({ provider }),
      now,
      roomAt: () => undefined
    })

  const fundedClaude: ProviderRateLimits['extraUsage'] = {
    enabled: true,
    unit: 'currency',
    balance: 20,
    currencyCode: 'USD',
    spent: 5,
    spendLimit: 25,
    spentPercent: 20,
    disabledReason: null,
    resetsAt: null
  }
  const fundedCodex: ProviderRateLimits['extraUsage'] = {
    enabled: true,
    unit: 'credits',
    balance: 100,
    unlimited: false,
    disabledReason: null,
    resetsAt: null
  }
  expect(check('claude', fundedClaude)).toMatchObject({
    resetsAt: STOPPED_AT + 4 * MINUTE,
    early: 'named'
  })
  expect(check('claude', { ...fundedClaude, spentPercent: 100, balance: 0 }).early).toBeUndefined()
  expect(
    check('claude', fundedClaude, {
      ...usageLimitFromBlockers([{ provider: 'claude', scope: 'credits', resetsAt }])!
    }).early
  ).toBeUndefined()
  expect(check('codex', fundedCodex)).toMatchObject({
    resetsAt: STOPPED_AT + 4 * MINUTE,
    early: 'named'
  })
  expect(check('codex', { ...fundedCodex, balance: 0 }).early).toBeUndefined()
  expect(
    check('codex', fundedCodex, {
      ...usageLimitFromBlockers([{ provider: 'codex', scope: 'credits', resetsAt }])!
    }).early
  ).toBeUndefined()
})

it('skips saved Antigravity lookups for noEarly and exhausted cuts while keeping second tries and active-account holds', async () => {
  const now = STOPPED_AT + 5 * MINUTE
  const resetsAt = STOPPED_AT + 4 * DAY
  const home = { variable: 'GEMINI_HOME', path: '/homes/a' }
  const chats = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
  for (let i = 0; i < 100; i++) {
    const id = `agy-${i}`
    chats.set(
      id,
      agentSessionRecordFixture({
        sessionId: id,
        provider: 'antigravity',
        location: { executionHostId: 'local' },
        accountHome: home,
        launchedAccount: { accountId: 'a', accountHome: home, route: 'managed', fence: 1 },
        providerHandleChain: [
          {
            linkId: id,
            origin: 'created',
            mintedAtFence: 1,
            observedAt: STOPPED_AT,
            handle: {
              agent: 'antigravity',
              transport: 'acp',
              nativeId: id,
              resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-2.5-pro' })
            }
          }
        ]
      })
    )
  }
  let savedCalls = 0
  const reading: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'ok',
    error: null,
    updatedAt: STOPPED_AT + 3 * MINUTE,
    session: null,
    weekly: null,
    buckets: [{ ...usageWindow(60, 10_080, resetsAt), id: 'gemini-weekly', name: 'Gemini' }]
  }
  const holds = new UsageLimitAccountHolds()
  const host = {
    store: { getRecord: (id: string) => chats.get(id) ?? null },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      subscribe: () => () => {},
      isWorkspaceAsleep: () => false,
      launchAccountId: () => 'a',
      savedAntigravityUsage: () => {
        savedCalls++
        return reading
      }
    }
  }
  const baseCut = { turnItemId: 'turn', turnEndedAt: STOPPED_AT, resetsAt, chain: 0, fence: 1 }
  for (const id of chats.keys()) {
    await holds.attribute(id, host, baseCut, now)
  }
  for (const id of chats.keys()) {
    expect(holds.schedulable(id, baseCut, now)).toBe(true)
    expect(holds.verdict(id, baseCut, now, { noEarly: true }).early).toBeUndefined()
    expect(
      holds.ready(
        id,
        { ...baseCut, chain: 2, block: { startedAt: STOPPED_AT, earlyTries: 2 } },
        now
      )
    ).toBe(false)
  }
  expect(savedCalls).toBe(0)

  expect(
    holds.ready(
      'agy-0',
      { ...baseCut, chain: 1, block: { startedAt: STOPPED_AT, earlyTries: 1 } },
      now
    )
  ).toBe(true)
  expect(savedCalls).toBe(1)

  // Active-account spend checks still run on noEarly and exhausted cuts.
  const laterReset = resetsAt + DAY
  let activeReads = 0
  const claudeHold = accountHoldVerdict({
    cut: { ...baseCut, chain: 2, block: { startedAt: STOPPED_AT, earlyTries: 2 } },
    movedCut: false,
    awaitingRoom: false,
    relaunched: false,
    noEarly: true,
    scope: {
      scope: 'host',
      account: {
        key: 'a',
        refresh: () => false,
        read: () => {
          activeReads++
          return {
            provider: 'claude',
            status: 'ok',
            error: null,
            updatedAt: resetsAt + MINUTE,
            session: usageWindow(100, 300, laterReset),
            weekly: null
          }
        }
      }
    },
    hold: { cut: 'turn' },
    demand: recordQuotaDemand({ provider: 'claude' }),
    now: resetsAt + 2 * MINUTE,
    roomAt: () => undefined
  })
  expect(activeReads).toBe(1)
  expect(claudeHold.resetsAt).toBe(laterReset)
})
