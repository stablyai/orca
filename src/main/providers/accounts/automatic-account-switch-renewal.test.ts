import { afterEach, expect, it, vi } from 'vitest'
import { automaticAccountSwitchAttemptSchema } from '../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type * as telemetryClient from '../../telemetry/client'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { switchAccountAfterLimit } from './automatic-account-switch'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../telemetry/client', async (original) => ({
  ...(await original<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

const UNTIL = NOW + 24 * HOUR
const RENEWED_UNTIL = UNTIL + 48 * HOUR
type Rig = Awaited<ReturnType<typeof createRenewalRig>>
let open: Rig | undefined

const start = async (...args: Parameters<typeof createRenewalRig>) =>
  (open = await createRenewalRig(...args))

afterEach(async () => {
  await open?.dispose()
  open = undefined
  installClaudeProfileRouter(undefined)
  tracked.length = 0
})

it.each([
  ['codex', 'x.w.10080'],
  ['codex', 'all'],
  ['claude', 'c.7d']
] as const)(
  'continues once after selection evicts the %s %s renewal reading',
  async (provider, bucket) => {
    const key = `v1:m:b:${bucket}`
    const until = UNTIL
    const t = await start(provider, ['a', 'b'], 'a', { [key]: until, other: until })
    const { deps, active, selected, targetHold, now, rateLimits, cache } = t
    cache.set('b', t.reading('b', 8, until + HOUR))
    let refused = false
    const attempt = (turnEndedAt: number) => {
      return switchAccountAfterLimit(
        {
          provider,
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run(),
          cuts: [
            {
              id: 'stopped',
              launchedAccountId: active(),
              home: selected(),
              sourceProof: { kind: 'managed', accountId: active() },
              cut: {
                chain: 0,
                fence: 1,
                turnItemId: String(turnEndedAt),
                turnEndedAt,
                resetsAt: until,
                blockers:
                  bucket === 'all'
                    ? undefined
                    : [
                        provider === 'claude'
                          ? { provider, scope: '7d', resetsAt: until }
                          : { provider, scope: 'window', minutes: 10080, resetsAt: until }
                      ]
              }
            }
          ]
        },
        {
          ...deps,
          select: async (_id, commit) => {
            commit(() => true)
            refused = true
            return undefined
          }
        }
      )
    }
    const initial = t.settings()
    await attempt(NOW - 100)
    expect(refused).toBe(true)
    expect(t.settings().accountCooldowns?.[provider]?.[key]).toBe(until)
    expect(t.settings().automaticAccountSwitchHandledCuts?.[provider]).toBeUndefined()
    t.replaceSettings(initial)
    const original = t.thread()
    await t.stop(SESSION, NOW + HOUR, NOW + 10)
    t.enable()
    await t.sweep()
    expect(active()).toBe('b')
    expect(rateLimits.cachedAccountUsage(provider, true).size).toBe(0)
    expect(targetHold('b', undefined, now())).toBeUndefined()
    await eventually(() => expect(t.sends(SESSION)).toBe(1))
    await t.sweep()
    expect(t.sends(SESSION)).toBe(1)
    expect(t.thread()).toBe(original)
    expect(t.record().launchedAccount?.accountHome).toEqual(selected())
    expect(t.settings().accountCooldowns?.[provider]).toEqual({
      'v1:m:a:all': NOW + HOUR,
      other: until
    })
    rateLimits['updateState']({
      ...rateLimits['state'],
      [provider]: {
        ...t.reading('b', 0, until),
        status: 'error',
        error: 'unavailable',
        updatedAt: now(),
        weekly: null
      }
    })
    expect(targetHold('b', undefined, now())).toBeUndefined()
    t.replaceSettings(structuredClone(t.settings()))
    expect(
      switchTargetHold(provider, t.settings, () => null)('b', undefined, now())
    ).toBeUndefined()
    refused = false
    await attempt(NOW - 100)
    expect(refused).toBe(false)
    expect(t.settings().accountCooldowns?.[provider]?.[key]).toBeUndefined()
    await attempt(now())
    expect(targetHold('b', undefined, now())).toBe(until)
  }
)

const markOnB = (provider: 'claude' | 'codex', weekly: boolean) =>
  `v1:m:b:${!weekly ? 'all' : provider === 'claude' ? 'c.7d' : 'x.w.10080'}`

// B's old mark is out of date and A runs out while another chat is already stopped on B.
async function startBesideStopOnB(
  provider: 'claude' | 'codex',
  {
    stopsOnA = 1,
    offset = 0,
    stoppedAt = NOW - 10
  }: {
    stopsOnA?: number
    offset?: number
    stoppedAt?: number | null
  } = {}
) {
  const weekly = provider === 'claude'
  const t = await start(provider, ['a', 'b', 'c'], 'a', { [markOnB(provider, weekly)]: UNTIL })
  for (const id of ['b', 'c']) {
    t.cache.set(id, t.reading(id, 8, RENEWED_UNTIL))
  }
  for (let i = 1; i < stopsOnA; i++) {
    await t.attachOn(`session-a-${i}`, 'a')
    await t.stop(`session-a-${i}`, NOW + HOUR, NOW - 10)
  }
  await t.attachOn('session-b', 'b')
  if (stoppedAt !== null) {
    await t.stop('session-b', UNTIL - offset, stoppedAt, weekly)
  }
  await t.stop(SESSION, NOW + HOUR, NOW + 10)
  return t
}

it.each([
  ['codex', { stoppedAt: NOW - 10 }],
  ['codex', { stoppedAt: NOW + 20 }],
  ['claude', { stoppedAt: NOW - 10 }],
  ['claude', { stoppedAt: NOW + 20 }],
  ['codex', { offset: 1000 }],
  ['codex', { stopsOnA: 64 }]
] as const)(
  'stays on a renewed %s account with an earlier stop there (%o)',
  async (provider, at) => {
    const t = await startBesideStopOnB(provider, at)
    const threads = [t.thread(), t.thread('session-b')]
    t.enable()
    await t.sweep()
    await eventually(() => {
      expect(t.sends(SESSION)).toBe(1)
      expect(t.sends('session-b')).toBe(1)
    })
    await t.sweep()
    expect([t.sends(SESSION), t.sends('session-b')]).toEqual([1, 1])
    expect([t.thread(), t.thread('session-b')]).toEqual(threads)
    expect(t.moves).toEqual(['b'])
    expect(
      t.settings().accountCooldowns?.[provider]?.[markOnB(provider, provider === 'claude')]
    ).toBe(undefined)
  }
)

it.each(['codex', 'claude'] as const)(
  'moves on once when the renewed %s account refuses the continued chat',
  async (provider) => {
    const t = await startBesideStopOnB(provider)
    t.enable()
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
    expect(
      t.settings().accountCooldowns?.[provider]?.[markOnB(provider, provider === 'claude')]
    ).toBe(UNTIL)
  }
)

it.each([
  ['codex', 'unnamed_mark'],
  ['claude', 'other']
] as const)(
  'reports once why a stopped %s chat found every account cooling down',
  async (provider, room) => {
    const t = await start(provider, ['a', 'b'], 'a', { 'v1:m:b:all': UNTIL })
    t.cache.set('b', t.reading('b', 8, UNTIL))
    t.setClock(NOW + 3000)
    await t.stop(SESSION, UNTIL, NOW + 2000)
    t.enable()
    await t.sweep()
    await t.sweep()
    const attempts = tracked.filter((e) => e.event === 'automatic_account_switch_attempt')
    expect(attempts.map((e) => e.props)).toEqual([
      {
        provider,
        surface: 'chat',
        runtime: 'local',
        outcome: 'skipped',
        reason: 'all-cooling-down',
        skip_reason: 'all-cooling-down',
        cooldown_room: room,
        onward: false,
        hop: 0
      }
    ])
    expect(automaticAccountSwitchAttemptSchema.safeParse(attempts[0].props).success).toBe(true)
  }
)

it('leaves the renewed account when its reading is spent, and otherwise stays with work open', async () => {
  for (const [used, expected] of [
    [100, 'c'],
    [8, 'b']
  ] as const) {
    const t = await start('codex', ['a', 'b', 'c'], 'b', {})
    t.updateSettings({
      automaticAccountSwitchHandledCuts: { codex: [`renewed:${NOW}:v1:m:b:all:${UNTIL}`] }
    })
    t.cache.set('c', t.reading('c', 8, RENEWED_UNTIL))
    t.readLive(used, RENEWED_UNTIL)
    t.setOpenWork(() => used === 8)
    await t.attachOn('session-b', 'b')
    await t.stop('session-b', UNTIL, NOW - 10)
    t.enable()
    await t.sweep()
    await eventually(() => expect(t.sends('session-b')).toBe(1))
    expect(t.active()).toBe(expected)
    await t.dispose()
  }
  open = undefined
})

it('keeps a cancelled stop and the continue setting in force on a renewed account', async () => {
  const cancelled = await startBesideStopOnB('codex')
  const read = await cancelled.host.usageLimitContinue['deps'].readLoadedCut('session-b')
  await cancelled.host.usageLimitContinue.cancel({
    sessionId: 'session-b',
    turnItemId: read!.turnItemId,
    resetsAt: UNTIL
  })
  cancelled.enable()
  await cancelled.sweep()
  await eventually(() => expect(cancelled.sends(SESSION)).toBe(1))
  cancelled.setClock(NOW + 60_000)
  await cancelled.sweep()
  expect(cancelled.sends('session-b')).toBe(0)
  expect(cancelled.moves).toEqual(['b'])
  await cancelled.dispose()
  open = undefined

  const off = await startBesideStopOnB('codex')
  off.enable()
  off.updateSettings({
    nativeChatAutoContinueAfterUsageLimit: false,
    automaticAccountSwitching: false,
    accountCooldowns: {},
    activeCodexManagedAccountId: 'b',
    activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
    automaticAccountSwitchHandledCuts: { codex: [`renewed:${NOW}:v1:m:b:all:${UNTIL}`] }
  })
  await off.sweep()
  off.setClock(NOW + 60_000)
  await off.sweep()
  expect([off.sends(SESSION), off.sends('session-b')]).toEqual([0, 0])
})

it('treats a stop newer than the renewal as a new limit', async () => {
  const t = await startBesideStopOnB('codex', { stoppedAt: null })
  t.enable()
  await t.sweep()
  await eventually(() => expect(t.sends(SESSION)).toBe(1))
  expect(t.moves).toEqual(['b'])
  t.setClock(NOW + 3000)
  await t.stop('session-b', UNTIL, NOW + 2000)
  await t.sweep()
  await eventually(() => expect(t.sends('session-b')).toBe(1))
  expect(t.moves).toEqual(['b', 'c'])
  expect(t.settings().accountCooldowns?.codex?.[markOnB('codex', false)]).toBe(UNTIL)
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
    const weekly = window === 'weekly'
    const cooldowns = count === 3 ? { 'v1:m:c:all': NOW + 5 * 60_000 } : undefined
    const t = await start(provider, ['a', 'b', 'c'].slice(0, count), 'b', cooldowns ?? {})
    t.cache.set('a', t.reading('a', 8, NOW + 100 * HOUR))
    await t.attachOn('session-waiting', 'b')
    const original = t.thread('session-waiting')
    await t.stop('session-waiting', UNTIL, NOW + 10, weekly)
    let openWork = true
    t.setOpenWork((id) => id === 'session-waiting' && t.active() !== 'b' && openWork)
    t.enable()
    await t.sweep()
    expect([t.active(), t.sends('session-waiting')]).toEqual(['a', 0])
    t.cache.set('b', t.reading('b', used ?? 8, RENEWED_UNTIL, t.now()))
    t.setClock(NOW + 11_000)
    await t.stop(SESSION, NOW + HOUR, NOW + 10_995)
    await t.sweep()
    openWork = false
    expect(t.active()).toBe('b')
    await eventually(() => expect(t.sends(SESSION)).toBe(1))
    if (used !== undefined) {
      t.readLive(used, RENEWED_UNTIL)
    }
    // With no reading, the usual wait for one ends within three minutes.
    for (const at of [20_000, 60_000, 3 * 60_000]) {
      t.setClock(NOW + at)
      await t.sweep()
      if (!(await t.isStopped('session-waiting'))) {
        break
      }
    }
    await eventually(() => expect(t.sends('session-waiting')).toBe(1))
    t.setClock(t.now() + 60_000)
    await t.sweep()
    expect([t.sends(SESSION), t.sends('session-waiting')]).toEqual([1, 1])
    expect(t.thread('session-waiting')).toBe(original)
    expect(t.moves).toEqual(['a', 'b'])
  }
)
