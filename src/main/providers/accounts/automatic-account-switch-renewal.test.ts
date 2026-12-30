import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { CodexResetCreditCoordinator } from '../../codex-accounts/reset-credits/codex-reset-credit-coordinator'
import { buildCodexResetCreditExpectedScope } from '#shared/agent-accounts/codex/codex-reset-credit-scope'
import { recordManagedSourceCooldowns } from './automatic-switch-source-recording'
import { AutomaticPaneMover } from '../../runtime/session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import {
  makePty,
  makeRow,
  movedToDone,
  PANE_KEY
} from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { usageLimitFromBlockers } from '#shared/agent-session/failures/agent-session-usage-limit'
import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { standingRefusals } from './account-refusals'
import {
  getObservedAccountUsage,
  indexAccountUsageObservations
} from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { earliestOtherCoolingDownAccountResetAt } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { makeReading, retryCases } from './automatic-switch.test-fixture'
import { resolveNextHostAccount } from './next-account-resolution'
import * as fbCd from '../../../shared/settings/account-fallback-cooldowns'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as telemetryClient from '../../telemetry/client'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import * as resume from '../../codex/history/resume/codex-resume-account-eligibility'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { acceptOnB, createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'

vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn(async () => null)
}))
vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async () => {
    throw new Error('offline')
  }
}))

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../telemetry/client', async (original) => ({
  ...(await original<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

const limitHits = () => tracked.filter((e) => e.event === 'automatic_account_switch_limit_reached')
const DAY = 24 * HOUR
const UNTIL = NOW + DAY
const RENEWED_UNTIL = UNTIL + 48 * HOUR
const RENEWAL_OF_B = { codex: [`renewed:${NOW}:v1:m:b:all:${UNTIL}`] }
type Provider = 'claude' | 'codex'
let open: Awaited<ReturnType<typeof createRenewalRig>> | undefined

const start = async (...args: Parameters<typeof createRenewalRig>) =>
  (open = await createRenewalRig(...args))

afterEach(async () => {
  await open?.dispose()
  open = undefined
  installClaudeProfileRouter(undefined)
  tracked.length = 0
  vi.restoreAllMocks()
})

it('continues after a full reading taken after the refusal goes stale', async () => {
  const key = 'v1:m:b:all'
  const t = await start('codex', ['a', 'b'], 'a', { [key]: NOW + 5 * DAY })
  t.updateSettings({ accountFallbackCooldowns: { codex: { [key]: NOW + 5 * HOUR } } })
  t.readInactive('b', 100, NOW + 5 * DAY, NOW + 1)
  t.setClock(NOW + 2 * DAY)
  vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(
    makeReading('codex', 'b', { weekly: [10, NOW + 5 * DAY], updatedAt: t.now() })
  )
  await t.stop(SESSION, t.now() + HOUR, t.now() - 1)
  t.enable()
  await t.sweep()
  expect(t.moves).toEqual(['b'])
  await eventually(() => expect(t.sends()).toBe(1))
})

const markOnB = (provider: Provider, weekly = provider === 'claude') =>
  `v1:m:b:${!weekly ? 'all' : provider === 'claude' ? 'c.7d' : 'x.w.10080'}`

// B's old mark is out of date and A runs out while another chat is already stopped on B.
async function startBesideStopOnB(
  provider: Provider,
  { stopsOnA = 1, offset = 0, stoppedAt = NOW - 10, weekly = provider === 'claude' } = {}
) {
  const twin = !weekly && { 'v1:m:b:x.w.10080': UNTIL - 17_000 }
  const marks = { [markOnB(provider, weekly)]: UNTIL, ...twin, other: UNTIL }
  const t = await start(provider, ['a', 'b', 'c'], 'a', marks)
  t.readInactive('b', 8, RENEWED_UNTIL)
  t.readInactive('c', 8, RENEWED_UNTIL)
  for (let i = 1; i < stopsOnA; i++) {
    await t.attachOn(`session-a-${i}`, 'a')
    await t.stop(`session-a-${i}`, NOW + HOUR, NOW - 10)
  }
  await t.attachOn('session-b', 'b')
  await t.stop('session-b', UNTIL - offset, stoppedAt, weekly)
  await t.stop(SESSION, NOW + HOUR, NOW + 10)
  t.enable()
  return t
}

it.each([
  ['codex', { stoppedAt: NOW - 10 }],
  ['codex', { stoppedAt: NOW + 20 }],
  ['codex', { weekly: true }],
  ['claude', { stoppedAt: NOW - 10 }],
  ['claude', { stoppedAt: NOW + 20 }],
  ['codex', { offset: 1000 }],
  ['codex', { stopsOnA: 64 }]
] as const)(
  'continues both chats once on a renewed %s account with an earlier stop there (%o)',
  async (provider, at) => {
    const t = await startBesideStopOnB(provider, at)
    const threads = [t.thread(), t.thread('session-b')]
    const b = { accountId: 'b', runtime: 'host', wslDistro: null } as const
    const readB = () => getObservedAccountUsage(t.rateLimits.cachedAccountUsage(provider, true), b)
    expect(readB()).not.toBeNull()
    await t.sweep()
    expect(readB()).toBeNull()
    await eventually(() => expect([t.sends(), t.sends('session-b')]).toEqual([1, 1]))
    await t.sweep()
    expect([t.sends(), t.sends('session-b')]).toEqual([1, 1])
    expect([t.thread(), t.thread('session-b')]).toEqual(threads)
    expect(t.record().launchedAccount?.accountHome).toEqual(t.launchHome())
    expect(t.moves).toEqual(['b'])
    expect(t.marks()).toEqual({ 'v1:m:a:all': NOW + HOUR, other: UNTIL })
    expect(t.targetHold('b', undefined, t.now())).toBeUndefined()
  }
)

it('keeps the saved mark when the renewed account cannot be selected', async () => {
  const t = await startBesideStopOnB('codex')
  t.refuse()
  await t.sweep()
  expect(new Set(t.moves)).toEqual(new Set(['refused']))
  expect(t.marks()).toMatchObject({ 'v1:m:b:all': UNTIL, 'v1:m:b:x.w.10080': UNTIL - 17_000 })
  expect(t.settings().automaticAccountSwitchHandledCuts?.codex).toBeUndefined()
})

it.each(['codex', 'claude'] as const)(
  'moves on once when the renewed %s account refuses the continued chat',
  async (provider) => {
    const t = await startBesideStopOnB(provider)
    await t.sweep()
    await eventually(() => expect(t.sends('session-b')).toBe(1))
    await t.acceptLast('session-b')
    t.setClock(NOW + 5000)
    await t.stop('session-b', UNTIL, NOW + 4000, provider === 'claude', 'refused')
    await t.sweep()
    await eventually(() => expect(t.sends('session-b')).toBe(2))
    t.setClock(NOW + 30_000)
    await t.sweep()
    expect(t.moves).toEqual(['b', 'c'])
    expect(t.sends('session-b')).toBe(2)
    expect(t.marks()?.[markOnB(provider)]).toBe(UNTIL)
  }
)

it.each([
  ['codex', 'unnamed_mark'],
  ['claude', 'other']
] as const)(
  'reports once why a stopped %s chat found every account cooling down',
  async (provider, room) => {
    const t = await start(provider, ['a', 'b'], 'a', { 'v1:m:b:all': UNTIL })
    t.updateSettings({ accountFallbackCooldowns: { [provider]: { 'v1:m:b:all': NOW + 5 * HOUR } } })
    t.readInactive('b', 8, UNTIL, NOW - 1)
    t.setClock(NOW + 3000)
    await t.stop(SESSION, UNTIL, NOW + 2000)
    t.enable()
    await t.sweep()
    await t.sweep()
    const attempts = tracked.filter((e) => e.event === 'automatic_account_switch_attempt')
    const origin = { provider, surface: 'chat', runtime: 'local', onward: false, hop: 0 }
    const reason = 'all-cooling-down'
    const skip = {
      outcome: 'skipped',
      reason,
      skip_reason: reason,
      cooldown_room: room,
      reread: 'no_help'
    }
    expect(attempts.map((e) => e.props)).toEqual([{ ...origin, ...skip }])
  }
)

it.each([
  ['leaves the renewed account when its reading is spent', 100, 'c'],
  ['stays on the renewed account with work open', 8, 'b']
] as const)('%s', async (_name, used, expected) => {
  const t = await start('codex', ['a', 'b', 'c'], 'b', {})
  t.updateSettings({ automaticAccountSwitchHandledCuts: RENEWAL_OF_B })
  t.readInactive('c', 8, RENEWED_UNTIL)
  t.readLive(used, RENEWED_UNTIL)
  t.setOpenWork(() => used === 8)
  await t.attachOn('session-b', 'b')
  await t.stop('session-b', UNTIL, NOW - 10)
  t.enable()
  await t.sweep()
  await eventually(() => expect(t.sends('session-b')).toBe(1))
  expect(t.active()).toBe(expected)
})

it('keeps a cancelled stop cancelled on a renewed account', async () => {
  const t = await startBesideStopOnB('codex')
  const read = await t.host.usageLimitContinue['deps'].readLoadedCut('session-b')
  const cut = { sessionId: 'session-b', turnItemId: read!.turnItemId, resetsAt: UNTIL }
  await t.host.usageLimitContinue.cancel(cut)
  await t.sweep()
  await eventually(() => expect(t.sends()).toBe(1))
  t.setClock(NOW + 60_000)
  await t.sweep()
  expect(t.sends('session-b')).toBe(0)
  expect(t.moves).toEqual(['b'])
})

it('sends nothing on a renewed account while continuing is turned off', async () => {
  const t = await startBesideStopOnB('codex')
  t.updateSettings({
    nativeChatAutoContinueAfterUsageLimit: false,
    automaticAccountSwitching: false,
    accountCooldowns: {},
    activeCodexManagedAccountId: 'b',
    activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
    automaticAccountSwitchHandledCuts: RENEWAL_OF_B
  })
  await t.sweep()
  t.setClock(NOW + 60_000)
  await t.sweep()
  expect([t.sends(), t.sends('session-b')]).toEqual([0, 0])
})

const returns = [2, 3].flatMap((count) =>
  [undefined, 8, 60].flatMap((used) =>
    (['codex', 'claude'] as const).map((p) => [p, count, used] as const)
  )
)
it.each(returns)(
  'continues a waiting %s weekly stop once the host returns to its account (%s accounts, %s used)',
  async (provider, count, used) => {
    const marks: Record<string, number> = count === 3 ? { 'v1:m:c:all': NOW + 5 * 60_000 } : {}
    const t = await start(provider, ['a', 'b', 'c'].slice(0, count), 'b', marks)
    t.readInactive('a', 8, NOW + 100 * HOUR)
    await t.attachOn('session-waiting', 'b')
    const original = t.thread('session-waiting')
    await t.stop('session-waiting', UNTIL, NOW + 10, true)
    let openWork = true
    t.setOpenWork((id) => id === 'session-waiting' && t.active() !== 'b' && openWork)
    t.enable()
    await t.sweep()
    expect([t.active(), t.sends('session-waiting')]).toEqual(['a', 0])
    t.readInactive('b', used ?? 8, RENEWED_UNTIL)
    t.setClock(NOW + 11_000)
    await t.stop(SESSION, NOW + HOUR, NOW + 10_995)
    await t.sweep()
    openWork = false
    expect(t.active()).toBe('b')
    await eventually(() => expect(t.sends()).toBe(1))
    if (used !== undefined) {
      t.readLive(used, RENEWED_UNTIL)
    }
    // With no reading, the usual wait for one ends within three minutes.
    const stopped = () => t.host.usageLimitContinue['deps'].readLoadedCut('session-waiting')
    for (const at of [20_000, 60_000, 3 * 60_000]) {
      t.setClock(NOW + at)
      await t.sweep()
      if ((await stopped()) === null) {
        break
      }
    }
    await eventually(() => expect(t.sends('session-waiting')).toBe(1))
    t.setClock(t.now() + 60_000)
    await t.sweep()
    expect([t.sends(), t.sends('session-waiting')]).toEqual([1, 1])
    expect(t.thread('session-waiting')).toBe(original)
    expect(t.moves).toEqual(['a', 'b'])
  }
)

it.each(['v1:m:b:x.w.10080', 'v1:m:b:all', 'b'])(
  'resumes a Codex terminal on the renewed account marked %s',
  async (mark) => {
    const week = 'v1:m:b:x.w.10080'
    const marks = { 'v1:m:a:all': UNTIL, [mark]: UNTIL, [week]: UNTIL - 17_000 }
    const t = await start('codex', ['a', 'b'], 'a', marks)
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    t.readInactive('b', 8, RENEWED_UNTIL)
    const [before, sourceHome] = [t.settings(), t.launchHome().path]
    const open = (idle = true) =>
      resume.resolveEligibleSelectedCodexTarget({
        sourceHome,
        transcriptPath: t.transcriptPath,
        systemHomePath: '/unused',
        canAdvance: true,
        getSettings: t.settings,
        resolveSelectedHome: () => t.launchHome().path,
        observations: () => t.rateLimits.cachedAccountUsage('codex', true),
        now: Date.now,
        advanceBlockedSelection: (input) =>
          resume.runAdvanceBlockedCodexSelectionForResume(input, {
            getInFlight: () => null,
            setInFlight: () => {},
            settings: t.settings,
            saveState: t.updateSettings,
            usageRateLimits: () => t.rateLimits,
            structuredAgentLaunchEnv: () => ({}),
            selection: () => ({
              accountMutationIdle: () => true,
              selectHostAccountIfIdle: (id, commit) => t.select(id, () => commit(() => idle))
            })
          })
      })
    await expect(open(false)).rejects.toThrow()
    t.refuse()
    await expect(open()).rejects.toThrow()
    expect(t.moves).toEqual(['refused'])
    expect(t.settings()).toEqual(before)
    t.refuse(false)
    await expect(open()).resolves.toMatchObject({ owner: 'b' })
    expect(t.marks()).toEqual({ 'v1:m:a:all': UNTIL })
    const named = `renewed:${NOW}:${week}:${UNTIL - 17_000}`
    expect(t.settings().automaticAccountSwitchHandledCuts?.codex).toEqual(
      mark === week ? [named] : [...RENEWAL_OF_B.codex, named]
    )
  }
)

type ResolveInput = Parameters<typeof resolveNextHostAccount>[0]
type PickInput = Pick<ResolveInput, 'observations' | 'cooldowns'> & {
  active: string
  order?: string[]
}

function codexPicker(accounts: NonNullable<ResolveInput['settings']['codexManagedAccounts']>) {
  const ids = accounts.map((a) => a.id)
  return ({ active, order = ids, ...input }: PickInput) =>
    resolveNextHostAccount({
      ...input,
      provider: 'codex',
      settings: { codexManagedAccounts: accounts, providerAccountOrder: { codex: order } },
      launchEnv: {},
      activeAccount: { id: active, home: accounts.find((a) => a.id === active)!.managedHomePath },
      affectedChats: [],
      skipHistoryCheck: true,
      recordsRenewed: true,
      now: NOW
    })
}

it('picks the first account in saved order that an early reset freed', async () => {
  const t = await start('codex', ['a', 'b', 'c', 'd'], 'a', {})
  const pick = codexPicker(t.settings().codexManagedAccounts)
  const week = (id: string) => `v1:m:${id}:x.w.10080`
  const [aEnds, bEnds, cEnds, dEnds] = [5.2, 3.7, 2.1, 5.3].map((days) => NOW + days * DAY)
  const cooldowns = {
    [week('a')]: aEnds,
    'v1:m:a:all': aEnds + 17_000,
    [week('b')]: bEnds,
    [week('c')]: cEnds,
    [week('d')]: dEnds
  }
  const saved = { ...cooldowns }
  const usage = (readings: Record<string, readonly [number, number]>) => ({
    cooldowns,
    observations: indexAccountUsageObservations(
      null,
      Object.entries(readings).map(([accountId, weekly]) => {
        const at = { session: [0, NOW + 4 * HOUR] as const, weekly, updatedAt: NOW - HOUR }
        return { accountId, rateLimits: makeReading('codex', accountId, at) }
      })
    )
  })
  const spent = { a: [100, aEnds], b: [100, bEnds] } as const
  const freed = usage({ ...spent, c: [8, NOW + 6.5 * DAY], d: [35, NOW + 6.7 * DAY] })
  expect(await pick({ ...freed, active: 'a' })).toEqual({
    renewed: [week('c')],
    candidate: { id: 'c', label: 'c@example.test' }
  })
  expect(await pick({ ...freed, active: 'a', order: ['a', 'b', 'd', 'c'] })).toMatchObject({
    renewed: [week('d')],
    candidate: { id: 'd' }
  })
  const firstFreed = usage({ a: [0, NOW + 7 * DAY], b: [100, bEnds], d: [100, dEnds] })
  expect(await pick({ ...firstFreed, active: 'c' })).toMatchObject({
    renewed: [week('a'), 'v1:m:a:all'],
    candidate: { id: 'a' }
  })
  expect(cooldowns).toEqual(saved)
})

it.each([
  ['no named mark', [], UNTIL, 8],
  ['eleven minutes between dates', [10080], UNTIL - 11 * 60_000, 8],
  ['a full week', [10080], UNTIL, 100],
  ['unchanged dates after a credit', [10080], UNTIL, 0],
  ['rounded session and week', [299, 10079], UNTIL, 8]
] as const)('checks an unnamed mark with %s', async (_, windows, date, used) => {
  const week = 'v1:m:a:x.w.10080'
  const named = Object.fromEntries(windows.map((m) => [`v1:m:a:x.w.${m}`, date]))
  const cooldowns = { a: UNTIL, ...named }
  const t = await start('codex', ['b', 'a'], 'b', cooldowns)
  if (windows.length === 2) {
    t.readWindows('a', used, used)
  } else {
    t.readInactive('a', used, used === 0 ? UNTIL : RENEWED_UNTIL)
  }
  const settings = t.settings()
  const next = earliestOtherCoolingDownAccountResetAt('codex', settings, NOW, t.rateLimits)
  const observations = t.rateLimits.cachedAccountUsage('codex', true)
  const pick = codexPicker(settings.codexManagedAccounts)
  const result = await pick({ observations, cooldowns, active: 'b' })
  const blocked = used === 100
  const expected = blocked ? RENEWED_UNTIL : undefined
  expect([t.targetHold('a', undefined, NOW), next]).toEqual([expected, expected])
  expect(fbCd.activeCooldownKeys(settings, 'codex', t.rateLimits, NOW)).toEqual(
    blocked ? ['a', week] : []
  )
  expect(result).toMatchObject(
    blocked
      ? { reason: 'all-cooling-down', cooldownRoom: 'other' }
      : { candidate: { id: 'a' }, renewed: Object.keys(cooldowns) }
  )
})

describe('provider-dated marks after an early reset', () => {
  const MIN = 60_000
  const t4 = NOW + 4 * HOUR
  const d2 = NOW + 2 * DAY
  const [week, all] = ['v1:m:a:x.w.10080', 'v1:m:a:all']
  const reading = (used = 0, end = NOW + 7 * DAY) =>
    makeReading('codex', 'a', { session: [0, t4], weekly: [used, end], updatedAt: NOW })
  const fresh = reading()
  const claude = { ...fresh, provider: 'claude' as const }
  const live = { ...fresh.usageMetadata, source: 'live-session' as const }
  const full = reading(100)
  const paid: ProviderRateLimits = {
    ...claude,
    extraUsage: {
      unit: 'currency',
      currencyCode: 'USD',
      enabled: true,
      disabledReason: null,
      balance: null,
      spent: 1,
      spendLimit: 100,
      spentPercent: 10,
      resetsAt: null
    }
  }
  type Case = [string, string, number, ProviderRateLimits, number?]
  const kept: Case[] = [
    ['a Claude refusal as recent as the reading', all, NOW + 5 * DAY, claude, NOW + 5 * HOUR],
    ['a later reset read before refusal', week, d2, reading(98, d2 + 10 * MIN), NOW + 5 * HOUR + 1],
    ['a Claude model without a meter', 'v1:m:a:c.ordinaryWeekly', d2, claude],
    ['a full Fable week', 'v1:m:a:c.fableWeekly', d2, { ...claude, fableWeekly: full.weekly }],
    ['a Claude model without a meter beside paid usage', 'v1:m:a:c.ordinaryWeekly', d2, paid],
    ['a credit limit', 'v1:m:a:x.credits', d2, fresh],
    ['a failed reading', week, d2, { ...fresh, status: 'error', error: 'network' }],
    ['a live-session reading', week, d2, { ...fresh, usageMetadata: live }],
    ['a guess newer than the reading', week, t4, { ...fresh, updatedAt: NOW - 2 * HOUR }, t4]
  ]
  it.each(kept)('keeps blocking for %s', (_, key, until, limits, stamp) => {
    const provider = limits.provider === 'claude' ? 'claude' : 'codex'
    const obs = indexAccountUsageObservations(limits, [])
    const accountCooldowns = { [provider]: { [key]: until } }
    const fallback = stamp && { accountFallbackCooldowns: { [provider]: { [key]: stamp } } }
    const settings = { accountCooldowns, ...fallback }
    expect(fbCd.activeCooldownKeys(settings, provider, obs, NOW)).toEqual([key])
  })

  it('ignores a prebuilt usage index from another service or revision', () => {
    const settings = { accountCooldowns: { codex: { [week]: d2 } } }
    const service = (weekEnds: number) => {
      const obs = indexAccountUsageObservations(reading(8, weekEnds), [])
      return { cachedAccountUsage: () => obs, cachedUsageRevision: () => 2 }
    }
    const observations = service(d2).cachedAccountUsage()
    for (const [other, revision] of [
      [true, 2],
      [false, 1]
    ] as const) {
      const svc = service(NOW + 7 * DAY)
      const indexed = { service: other ? service(d2) : svc, revision, observations }
      expect(fbCd.effectiveProviderCooldowns(settings, 'codex', svc, NOW, indexed)).toEqual({})
    }
  })
})

// a is the limited account, where the usage comes back; c is one more that works.
it.each(['c', 'a'])('goes on to %s when a Claude account has no plan', async (last) => {
  const t = await start('claude', last === 'c' ? ['a', 'b', 'c'] : ['a', 'b'], 'a', {})
  await t.stop(SESSION, NOW + 3 * HOUR, NOW)
  await acceptOnB(t)
  t.setOpenWork(() => t.active() === 'c')
  await t.stop(SESSION, 'no-plan', NOW + 4000, false, 'second', true)
  const root = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
  const wait = await t.onwardWait(last)
  expect(wait).toEqual([root, root, last === 'c' ? 'held' : NOW + 3 * HOUR])
  expect(t.sends()).toBe(1)
  t.setOpenWork(() => false)
  if (last === 'a') {
    t.setClock(NOW + 3 * HOUR + 150_000)
  }
  await t.sweep()
  await eventually(() => expect(t.sends()).toBe(2))
  expect(t.settings().claudeManagedAccounts[1]).not.toHaveProperty('signedOutAt')
  expect(t.marks()).toMatchObject({ 'v1:m:b:all': NOW + 4000 + DAY })
})

it.each(retryCases)('retries %s when %s', async (provider, scenario, used, count, unnamed) => {
  const batch = scenario === 'fresh chat joins'
  const hand = scenario === 'person picked'
  const t = await start(provider, ['a', 'b', 'c'].slice(0, count), 'a', {})
  const end = NOW + 3 * HOUR
  if (unnamed) {
    t.readWindows('b', 10, 99)
  } else {
    t.readInactive('b', 99, UNTIL)
  }
  if (count === 3) {
    t.readInactive('c', 8, UNTIL)
  }
  const resetAt = unnamed ? unnamed.hours && NOW + unnamed.hours * HOUR : end
  await t.stop(SESSION, resetAt, NOW, !unnamed)
  await acceptOnB(t)
  if (batch) {
    await t.attachOn('session-b', 'b')
  }
  t.updateSettings({ automaticAccountSwitching: false })
  const second = scenario === 'b signs out' ? 'signed-out' : NOW + 4.5 * HOUR
  await t.stop(SESSION, second, NOW + 4000, !unnamed, 'second', true)
  if (batch) {
    await t.stop('session-b', NOW + 4.5 * HOUR, NOW + 4000, true)
  }
  const follow = hand || scenario === 'host moved' || scenario === 'upgrade'
  t.updateSettings({
    automaticAccountSwitching: true,
    ...(batch || follow || unnamed ? { accountCooldowns: {} } : {}),
    ...(follow && {
      activeCodexManagedAccountId: 'a',
      activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
    }),
    ...(hand && { automaticAccountSwitchFloors: { codex: NOW + 2000 } })
  })
  if (unnamed) {
    t.readWindows('a', unnamed.session, unnamed.weekly)
  } else if (follow) {
    t.readLive(used, end)
  } else {
    const stale = scenario === 'both refuse' || scenario === 'b signs out'
    const reset = scenario === 'new period' ? RENEWED_UNTIL : stale ? UNTIL : end
    t.readInactive('a', used, reset, scenario === 'both refuse' ? NOW : t.now())
  }
  await t.sweep()
  if (batch) {
    await eventually(() => expect(t.sends('session-b')).toBe(1))
    expect(t.active()).toBe('a')
    await eventually(() => expect(t.sends()).toBe(2))
    return
  }
  const stillHigh = scenario === 'new period' && used > 50
  if (scenario === 'both refuse' || stillHigh || unnamed?.blocked) {
    expect(t.moves).toEqual(['b'])
    expect(t.sends()).toBe(1)
    if (unnamed) {
      return
    }
    t.setClock(end + 1000)
    await t.sweep()
  }
  await eventually(() => expect(t.sends()).toBe(2))
  await t.sweep()
  expect(t.active()).toBe('a')
  expect(t.sends()).toBe(2)
  if (scenario === 'b signs out') {
    const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'second' })
    expect(await t.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
  }
  if (scenario === 'host moved') {
    await t.acceptLast(SESSION)
    t.setClock(NOW + 10_000)
    await t.stop(SESSION, end, NOW + 9000, true, 'third', true)
    await t.sweep()
    expect(limitHits().map((e) => e.props.repeat_account)).toEqual([undefined, true])
  }
})

it.each([
  ['resumes on a saved account with room', {}, 22, 1],
  ['waits while that account is paused', { pausedAccounts: { codex: ['b'] } }, 22, 0],
  ['waits while its usage is unknown', {}, undefined, 0],
  ['waits with automatic switching off', { automaticAccountSwitching: false }, 22, 0]
])('after a restart lost a manual pick, a stopped chat %s', async (_, patch, used, sends) => {
  const t = await start('codex', ['a', 'b'], 'a', {})
  t.enable()
  await t.stop(SESSION, UNTIL, NOW, true)
  t.updateSettings({
    activeCodexManagedAccountId: 'b',
    activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
    automaticAccountSwitchFloors: { codex: NOW + 500 },
    ...patch
  })
  await t.sweep()
  t.setClock(NOW + 150_000)
  if (used !== undefined) {
    t.readLive(used, UNTIL)
  }
  // A chat still busy after its turn is skipped, which would hide the check under test.
  await eventually(() => expect(t.host.usageLimitContinue['deps'].agentBusy?.(SESSION)).toBe(false))
  await eventually(async () => {
    await t.sweep()
    expect(t.sends()).toBe(sends)
  })
  await t.sweep()
  expect(t.sends()).toBe(sends)
  expect(t.record().launchedAccount?.accountId).toBe(sends ? 'b' : 'a')
  expect(t.active()).toBe('b')
})

it.each(['codex', 'claude'] as const)(
  'excludes a refused early %s retry on its own account from repeat switches',
  async (provider) => {
    const t = await start(provider, ['a', 'b'], 'a', { 'v1:m:b:all': UNTIL })
    t.enable()
    await t.stop(SESSION, UNTIL, NOW, true)
    t.setClock(NOW + 60_000)
    t.readLive(8, UNTIL)
    await t.sweep()
    t.setClock(NOW + 80_000)
    await t.sweep()
    await eventually(() => expect(t.sends()).toBe(1))
    await t.acceptLast(SESSION)
    expect(limitHits()).toHaveLength(0)
    t.setClock(NOW + 85_000)
    await t.stop(SESSION, UNTIL, NOW + 84_000, true, 'second', true)
    await t.sweep()
    expect(limitHits()).toHaveLength(1)
    expect(limitHits()[0].props).not.toHaveProperty('repeat_account')
  }
)

it.each([
  ['claude', '5 hours', ['5h'], 'session', 300, true],
  ['claude', 'week', ['7d'], 'weekly', 10080, true],
  ['claude', 'Fable week', ['fableWeekly'], 'fableWeekly', 10080, true],
  ['claude', 'Opus or Sonnet week', ['ordinaryWeekly'], 'weekly', 10080, false],
  ['claude', 'credits', ['credits'], 'weekly', 10080, false],
  ['claude', 'spend cap only', [], 'monthly', 43200, false],
  ['claude', 'unnamed', [], 'weekly', 10080, true],
  ['claude', '5 hours and Fable', ['5h', 'fableWeekly'], 'fableWeekly', 10080, true],
  ['codex', '5 hours', [300], 'session', 300, true],
  ['codex', 'week', [10080], 'weekly', 10080, true],
  ['codex', 'month', [43200], 'monthly', 43200, true],
  ['codex', 'other duration', [120], 'session', 120, true],
  ['codex', 'rounded session length', [299], 'session', 300, true],
  ['codex', 'rounded week length', [10079], 'weekly', 10080, true],
  ['codex', 'rounded 5 hours and week', [299, 10079], 'weekly', 10080, true],
  ['codex', 'unusual session length', [120], 'session', 300, true],
  ['codex', 'credits', ['credits'], 'weekly', 10080, false],
  ['codex', 'spend cap only', [], 'monthly', 43200, false],
  ['codex', 'unnamed', [], 'weekly', 10080, false],
  ['codex', '5 hours and week', [300, 10080], 'weekly', 10080, true],
  ['codex', 'week and credits', [10080, 'credits'], 'weekly', 10080, false]
] as const)(
  'checks %s refusals against the matching meter for %s',
  (provider, name, scopes, meter, windowMinutes, releases) => {
    for (const resetsAt of [undefined, UNTIL]) {
      const blockers = scopes.map((scope) =>
        typeof scope === 'number'
          ? { provider, scope: 'window', minutes: scope, resetsAt }
          : { provider, scope, resetsAt }
      )
      const limit = blockers.length ? usageLimitFromBlockers(blockers)! : { resetsAt }
      const cut = { ...limit, id: 'b', turnEndedAt: NOW - 1 }
      for (const usedPercent of [10, 50, 99, undefined]) {
        const reading = makeReading(provider, 'b', {
          updatedAt: NOW,
          ...(meter !== 'monthly' && { session: [10, UNTIL], weekly: [10, UNTIL] })
        })
        reading[meter] =
          usedPercent === undefined
            ? null
            : { usedPercent, windowMinutes, resetsAt: UNTIL, resetDescription: null }
        const obs = indexAccountUsageObservations(reading, [])
        const excluded = (history: (typeof cut)[]) =>
          standingRefusals(history, NOW, provider, { automaticAccountSwitching: true }, obs).has(
            'b'
          )
        expect(excluded([cut]), JSON.stringify({ name, resetsAt, usedPercent })).toBe(
          !releases || usedPercent === undefined || usedPercent === 99
        )
        expect(excluded([cut, { ...cut, turnEndedAt: NOW - 2 }])).toBe(true)
        // An earlier refusal that had already ended does not use up the early return.
        const ended = { id: 'b', turnEndedAt: NOW - DAY, resetsAt: NOW - HOUR }
        expect(excluded([cut, ended])).toBe(excluded([cut]))
      }
    }
  }
)

it.each(['codex', 'claude'] as const)(
  'continues a %s terminal after selection evicts the reading that cleared a guess',
  async (provider) => {
    const key = 'v1:m:b:all'
    const guessed = { [key]: NOW + 4 * HOUR }
    const t = await start(provider, ['a', 'b'], 'a', guessed)
    vi.spyOn(Date, 'now').mockImplementation(t.now)
    t.updateSettings({ accountFallbackCooldowns: { [provider]: guessed } })
    t.readInactive('b', 99, UNTIL)
    const pane = {
      agent: provider,
      paneKey: PANE_KEY,
      pty: makePty(),
      session: { key: 'session_id' as const, id: 'session' }
    }
    const row = makeRow({ agentType: provider, receivedAt: NOW, stateStartedAt: NOW })
    row.mainAgent!.stateStartedAt = NOW
    let account = 'a'
    t.adapter.terminal = {
      agents: [provider],
      resumes: true,
      limit: () => ({}),
      panes: async () => [pane],
      paneForKey: () => pane,
      paneAccount: () => account,
      hostAccount: t.active,
      paneStillMoves: () => true
    }
    const isSwitchingEnabled = () => true
    const phaseOf = () => 'done' as const
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled,
      phaseOf,
      continuesAfterUsageLimit: () => true,
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (_, opts, current, beforeStop) =>
        (await current()) && beforeStop(pane.pty)
          ? { ok: true, ptyId: 'next', followupAccepted: Promise.resolve(!!opts.followupPrompt) }
          : { ok: false, reason: 'busy' }
    })
    const stop = () => {
      const trigger = new TerminalUsageLimit({
        isSwitchingEnabled,
        phaseOf,
        now: t.now,
        adapters: () => new Map([[provider, t.adapter]]),
        paneMover: () => mover,
        hostLaunchHome: async () => t.launchHome(),
        readHookRow: () => row,
        readCooldowns: () =>
          fbCd.effectiveProviderCooldowns(t.settings(), provider, t.rateLimits, t.now())
      })
      trigger.observe(movedToDone({ at: row.stateStartedAt }))
      return trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
    }
    t.refuse()
    await stop()
    expect(t.moves).toEqual(['refused'])
    expect(t.marks()?.[key]).toBe(guessed[key])
    expect(t.settings().accountFallbackCooldowns?.[provider]?.[key]).toBe(guessed[key])
    t.refuse(false)
    const outcome = await stop()
    expect(t.active()).toBe('b')
    expect(t.rateLimits.cachedAccountUsage(provider, true).size).toBe(0)
    expect(outcome).toEqual({ outcome: 'moved', continued: true })
    expect(t.marks()?.[key]).toBeUndefined()
    expect(t.settings().accountFallbackCooldowns?.[provider]?.[key]).toBeUndefined()
    expect(
      t
        .settings()
        .automaticAccountSwitchHandledCuts?.[provider]?.some((id) => id.startsWith('renewed:'))
    ).toBe(false)
    account = 'b'
    row.stateStartedAt = row.mainAgent!.stateStartedAt = t.now()
    await stop()
    expect(t.marks()?.[key]).toBe(t.now() + 5 * HOUR)
  }
)

it.each([undefined, UNTIL])(
  'keeps a refilled account free of an older stop (end %s)',
  async (end) => {
    const key = 'v1:m:a:all'
    const t = await start('codex', ['a', 'b'], 'a', { [key]: end ?? NOW + 5 * HOUR })
    t.updateSettings({ accountFallbackCooldowns: { codex: { [key]: NOW + 5 * HOUR } } })
    vi.spyOn(Date, 'now').mockImplementation(t.now)
    const [account] = t.settings().codexManagedAccounts
    const target = { runtime: 'host' as const, wslDistro: null }
    const codex = {
      ...makeReading('codex', 'a', { weekly: [100, UNTIL], updatedAt: NOW }),
      rateLimitResetCredits: { availableCount: 1 }
    }
    const state = { codexTarget: target, codex }
    let ledger = { version: 1, attempts: [] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the settled reset path runs, on fixture settings.
    const coordinator = new CodexResetCreditCoordinator({
      store: {
        getSettings: t.settings,
        updateSettings: t.updateSettings,
        parts: {
          codexResetCredits: {
            getCodexResetCreditAttemptLedger: () => ledger,
            replaceCodexResetCreditAttemptLedgerAndFlush: (next: typeof ledger) => (ledger = next)
          }
        }
      },
      serializeMutation: (run: () => unknown) => run(),
      managedHomePaths: { assertHostOwnership: () => {} },
      getSnapshot: async () => ({}),
      toSummary: (value: unknown) => value,
      rateLimits: {
        getState: async () => state,
        consumeCodexRateLimitResetCredit: async () => ({ outcome: 'reset', state })
      }
    } as unknown as ConstructorParameters<typeof CodexResetCreditCoordinator>[0])
    const scope = buildCodexResetCreditExpectedScope({ target, account, limits: codex })!
    await coordinator.consume('key', scope)
    expect(t.marks()).toEqual({})
    const old = {
      id: 'old',
      home: t.launchHome(),
      launchedAccountId: 'a',
      cut: { chain: 0, turnItemId: 'old', turnEndedAt: NOW, resetsAt: end }
    }
    const deps = { settings: t.settings, saveState: t.updateSettings }
    await recordManagedSourceCooldowns('codex', [old], 0, t.now() + 1, [account], () => true, deps)
    expect(t.marks()).toEqual({})
  }
)
