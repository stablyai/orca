import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { earliestOtherCoolingDownAccountResetAt } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { makeCodexAccounts, makeReading } from './automatic-switch.test-fixture'
import { resolveNextHostAccount } from './next-account-resolution'
import * as fbCd from '../../../shared/settings/account-fallback-cooldowns'
import { afterEach, describe, onTestFinished, expect, it, vi } from 'vitest'
import type * as telemetryClient from '../../telemetry/client'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import * as resume from '../../codex/history/resume/codex-resume-account-eligibility'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../telemetry/client', async (original) => ({
  ...(await original<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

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

const markOnB = (provider: Provider, weekly = provider === 'claude') =>
  `v1:m:b:${!weekly ? 'all' : provider === 'claude' ? 'c.7d' : 'x.w.10080'}`

// B's old mark is out of date and A runs out while another chat is already stopped on B.
async function startBesideStopOnB(
  provider: Provider,
  { stopsOnA = 1, offset = 0, stoppedAt = NOW - 10, weekly = provider === 'claude' } = {}
) {
  const marks = { [markOnB(provider, weekly)]: UNTIL, other: UNTIL }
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
    await t.sweep()
    // Selecting B evicted the reading that showed its room.
    expect(t.rateLimits.cachedAccountUsage(provider, true).has('b')).toBe(false)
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
  expect(t.marks()?.[markOnB('codex')]).toBe(UNTIL)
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
    t.readInactive('b', 8, UNTIL)
    t.setClock(NOW + 3000)
    await t.stop(SESSION, UNTIL, NOW + 2000)
    t.enable()
    await t.sweep()
    await t.sweep()
    const attempts = tracked.filter((e) => e.event === 'automatic_account_switch_attempt')
    const origin = { provider, surface: 'chat', runtime: 'local', onward: false, hop: 0 }
    const reason = 'all-cooling-down'
    const skip = { outcome: 'skipped', reason, skip_reason: reason, cooldown_room: room }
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
  [undefined, 8, 60].flatMap((used) => [
    ['codex', 'weekly', count, used] as const,
    ['codex', 'unnamed', count, used] as const,
    ['claude', 'weekly', count, used] as const
  ])
)
it.each(returns)(
  'continues a waiting %s %s stop once the host returns to its account (%s accounts, %s used)',
  async (provider, window, count, used) => {
    const marks: Record<string, number> = count === 3 ? { 'v1:m:c:all': NOW + 5 * 60_000 } : {}
    const t = await start(provider, ['a', 'b', 'c'].slice(0, count), 'b', marks)
    t.readInactive('a', 8, NOW + 100 * HOUR)
    await t.attachOn('session-waiting', 'b')
    const original = t.thread('session-waiting')
    await t.stop('session-waiting', UNTIL, NOW + 10, window === 'weekly')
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
    const t = await start('codex', ['a', 'b'], 'a', { 'v1:m:a:all': UNTIL, [mark]: UNTIL })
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
  }
)

type ResolveInput = Parameters<typeof resolveNextHostAccount>[0]
type PickInput = Pick<ResolveInput, 'observations' | 'cooldowns'> & {
  active: string
  order?: string[]
  at?: number
}

function codexPicker(ids: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'orca-resolver-early-reset-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const accounts = makeCodexAccounts(root, ids)
  const pick = ({ active, order = ids, at = NOW, ...input }: PickInput) =>
    resolveNextHostAccount({
      ...input,
      provider: 'codex',
      settings: { codexManagedAccounts: accounts, providerAccountOrder: { codex: order } },
      launchEnv: {},
      activeAccount: { id: active, home: accounts.find((a) => a.id === active)!.managedHomePath },
      affectedChats: [],
      skipHistoryCheck: true,
      recordsRenewed: true,
      now: at
    })
  return { accounts, pick }
}

it('picks the first account in saved order that an early reset freed', async () => {
  const { pick } = codexPicker(['a', 'b', 'c', 'd'])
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

it.each([true, false])('holds at the 5h boundary (session present: %s)', async (reported) => {
  const { accounts, pick } = codexPicker(['b', 'a'])
  const [until, at] = [NOW + 6 * HOUR, NOW + 50 * 60_000]
  const reading = makeReading('codex', 'a', {
    session: reported ? [0, NOW + 4 * HOUR] : undefined,
    weekly: [8, NOW + 6 * DAY],
    updatedAt: NOW
  })
  const observations = indexAccountUsageObservations(reading, [])
  const key = reported ? 'v1:m:a:all' : 'a'
  const cooldowns = { [key]: until }
  const settings = {
    automaticAccountSwitching: true,
    activeCodexManagedAccountId: 'b',
    codexManagedAccounts: accounts,
    accountCooldowns: { codex: cooldowns }
  }
  const service = {
    cachedAccountUsage: () => observations,
    cachedAntigravityAccounts: () => [],
    cachedUsageRevision: () => 1
  }
  const [getSettings, getService] = [() => settings, () => service]
  const hold = switchTargetHold('codex', getSettings, getService)
  const nextReset = (t: number) =>
    earliestOtherCoolingDownAccountResetAt('codex', settings, t, service)
  const pickAt = (t: number) => pick({ observations, cooldowns, active: 'b', at: t })
  expect([hold('a', undefined, at - 1), nextReset(at - 1)]).toEqual([undefined, undefined])
  expect(await pickAt(at - 1)).toMatchObject({ candidate: { id: 'a' }, renewed: [key] })
  expect([hold('a', undefined, at), nextReset(at)]).toEqual([until, until])
  const skip = { reason: 'all-cooling-down', cooldownRoom: 'unnamed_mark' }
  expect(await pickAt(at)).toMatchObject(skip)
})

describe('provider-dated marks after an early reset', () => {
  const MIN = 60_000
  const [t3, t4] = [NOW + 3 * HOUR, NOW + 4 * HOUR]
  const [d2, d5, d7] = [NOW + 2 * DAY, NOW + 5 * DAY, NOW + 7 * DAY]
  const [week, all] = ['v1:m:a:x.w.10080', 'v1:m:a:all']
  const reading = (used = 0, end = d7, session = 0) =>
    makeReading('codex', 'a', { session: [session, t4], weekly: [used, end], updatedAt: NOW })
  const fresh = reading()
  const monthly = { ...fresh.weekly!, windowMinutes: 43200 }
  const claude = { ...fresh, provider: 'claude' as const }
  const live = { ...fresh.usageMetadata, source: 'live-session' as const }
  const full = reading(100, d5)
  const old = { ...fresh, updatedAt: NOW - 25 * MIN }
  type Case = [string, string, number, ProviderRateLimits, boolean?]
  const kept: Case[] = [
    ['a session read before the limit', all, NOW + 290 * MIN, old],
    ['an unnamed Claude mark', all, d5, claude],
    ['a reset only 10 minutes later', week, d2, reading(98, d2 + 10 * MIN)],
    ['a full session beside a healthy week', all, t3, reading(10, d5, 100)],
    ['a monthly cap without a week', all, d2, { ...fresh, session: null, weekly: null, monthly }],
    ['a full week beside a healthy session', all, t3, full],
    ['a Claude model without a meter', 'v1:m:a:c.ordinaryWeekly', d2, claude],
    ['a full Fable week', 'v1:m:a:c.fableWeekly', d2, { ...claude, fableWeekly: full.weekly }],
    ['a credit limit', 'v1:m:a:x.credits', d2, fresh],
    ['a failed reading', week, d2, { ...fresh, status: 'error', error: 'network' }],
    ['a live-session reading', week, d2, { ...fresh, usageMetadata: live }],
    ['a guess newer than the reading', week, t4, { ...fresh, updatedAt: NOW - 2 * HOUR }, true]
  ]
  it.each(kept)('keeps blocking for %s', (_, key, until, limits, guess) => {
    const provider = limits.provider === 'claude' ? 'claude' : 'codex'
    const obs = indexAccountUsageObservations(limits, [])
    const accountCooldowns = { [provider]: { [key]: until } }
    const fallback = guess && { accountFallbackCooldowns: accountCooldowns }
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
      const svc = service(d7)
      const indexed = { service: other ? service(d2) : svc, revision, observations }
      expect(fbCd.effectiveProviderCooldowns(settings, 'codex', svc, NOW, indexed)).toEqual({})
    }
  })
})
