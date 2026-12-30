import { afterEach, expect, it, vi } from 'vitest'
import * as fbCd from '#shared/settings/account-fallback-cooldowns'
import type * as telemetryClient from '../../telemetry/client'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type * as recoveryHistory from './account-recovery-history'
import { recordNoSubscriptionCooldown } from './automatic-switch-source-recording'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'

const DAY = 24 * HOUR
const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../telemetry/client', async (original) => ({
  ...(await original<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))
vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async () => {
    throw new Error('offline')
  }
}))
const homeCheck = vi.hoisted((): { during?: () => void } => ({}))
vi.mock('./account-recovery-history', async (original) => {
  const actual = await original<typeof recoveryHistory>()
  return {
    ...actual,
    hasClaudeNonSubscriptionSettingsEnv: (path: string) => {
      homeCheck.during?.()
      return actual.hasClaudeNonSubscriptionSettingsEnv(path)
    }
  }
})

let open: Awaited<ReturnType<typeof createRenewalRig>> | undefined
afterEach(async () => {
  homeCheck.during = undefined
  tracked.length = 0
  await open?.dispose()
  open = undefined
})

it('records no cooldown for an account signed in again while its refused plan is handled', async () => {
  const t = (open = await createRenewalRig('claude', ['a', 'b', 'c'], 'a', {}))
  await t.stop(SESSION, NOW + 3 * HOUR, NOW)
  t.enable()
  await t.sweep()
  await eventually(() => expect(t.sends()).toBe(1))
  await t.acceptLast(SESSION)
  t.setClock(NOW + 5000)
  await t.stop(SESSION, 'no-plan', NOW + 4000, false, 'second', true)
  const signIn = vi.fn(() =>
    t.updateSettings({
      claudeManagedAccounts: t
        .settings()
        .claudeManagedAccounts.map((account) =>
          account.id === 'b' ? { ...account, lastAuthenticatedAt: NOW + 4500 } : account
        )
    })
  )
  homeCheck.during = signIn
  await t.sweep()
  expect(signIn).toHaveBeenCalled()
  expect(t.moves).toEqual(['b'])
  expect(t.marks()).not.toHaveProperty('v1:m:b:all')
})

it.each(['hold', 'no-plan'] as const)(
  'keeps a hold skip through an ok reading with room while an ended plan clears (%s)',
  async (kind) => {
    const t = (open = await createRenewalRig('claude', ['a', 'b', 'c'], 'a', {}))
    t.setClock(NOW + 2000)
    await t.stop(SESSION, NOW + 3 * HOUR, NOW + 1500)
    t.enable()
    await t.sweep()
    await eventually(() => expect(t.sends()).toBe(1))
    await t.acceptLast(SESSION)
    t.setClock(NOW + 5000)
    await t.stop(SESSION, kind, NOW + 4000, false, 'second', true)
    await t.sweep()
    await eventually(() => expect(t.moves).toEqual(['b', 'c']))
    await eventually(() => expect(t.sends()).toBe(2))
    expect(t.settings().claudeManagedAccounts[1]).not.toHaveProperty('signedOutAt')

    // Ten minutes later, an ok usage reading with room clears an ended plan but must not clear a hold.
    t.setClock(NOW + 10 * 60_000)
    t.readInactive('b', 10, NOW + 7 * DAY)
    const keysAfterOk = fbCd.activeCooldownKeys(
      t.settings(),
      'claude',
      t.rateLimits.cachedAccountUsage('claude', true),
      t.now()
    )
    expect(keysAfterOk.includes('v1:m:b:all')).toBe(kind === 'hold')
    const onwardAttempt = tracked
      .filter((e) => e.event === 'automatic_account_switch_attempt')
      .find((e) => e.props.onward === true)
    expect(onwardAttempt?.props.refusal).toBe(kind === 'hold' ? 'hold' : 'plan')
    if (kind === 'hold') {
      t.setClock(NOW + 4000 + DAY)
      expect(
        fbCd.activeCooldownKeys(
          t.settings(),
          'claude',
          t.rateLimits.cachedAccountUsage('claude', true),
          t.now()
        )
      ).not.toContain('v1:m:b:all')
    }
  }
)

it('keeps a hold skip across a settings reload with a 429 reading and picks C instead of B', async () => {
  const first = (open = await createRenewalRig('claude', ['a', 'b', 'c'], 'a', {}))
  first.setClock(NOW + 2000)
  await first.stop(SESSION, NOW + 3 * HOUR, NOW + 1500)
  first.enable()
  await first.sweep()
  await eventually(() => expect(first.sends()).toBe(1))
  await first.acceptLast(SESSION)
  first.setClock(NOW + 5000)
  await first.stop(SESSION, 'hold', NOW + 4000, false, 'second', true)
  await first.sweep()
  await eventually(() => expect(first.moves).toEqual(['b', 'c']))
  const savedCooldowns = structuredClone(first.settings().accountCooldowns?.claude ?? {})
  const savedFallback = structuredClone(first.settings().accountFallbackCooldowns?.claude ?? {})
  const firstRefusal = tracked.find(
    (e) => e.event === 'automatic_account_switch_attempt' && e.props.onward === true
  )?.props.refusal
  await first.dispose()
  open = undefined

  const reloaded = (open = await createRenewalRig('claude', ['a', 'b', 'c'], 'a', savedCooldowns))
  reloaded.updateSettings({ accountFallbackCooldowns: { claude: savedFallback } })
  reloaded.setClock(NOW + 15 * 60_000)
  reloaded.readInactiveError('b', 'rate-limited')
  reloaded.readInactive('c', 10, NOW + 7 * DAY)
  await reloaded.stop(SESSION, NOW + 4 * HOUR, NOW + 14 * 60_000)
  reloaded.enable()
  await reloaded.sweep()
  await eventually(() => expect(reloaded.moves).toEqual(['c']))
  await eventually(() => expect(reloaded.sends()).toBe(1))
  reloaded.setClock(NOW + 20 * 60_000)
  reloaded.readInactive('b', 10, NOW + 7 * DAY)
  expect(
    fbCd.activeCooldownKeys(
      reloaded.settings(),
      'claude',
      reloaded.rateLimits.cachedAccountUsage('claude', true),
      reloaded.now()
    )
  ).toContain('v1:m:b:all')
  expect(firstRefusal).toBe('hold')
})

it('finding 4: leaves an active hold out of unread even with fresh or missing readings, while ended plans still read', async () => {
  for (const hasFreshReading of [true, false]) {
    const held = (open = await createRenewalRig('claude', ['a', 'b'], 'a', {
      'v1:m:b:all': NOW + DAY
    }))
    held.updateSettings({
      accountFallbackCooldowns: { claude: { 'v1:m:b:all': NOW + DAY + 5 * HOUR } }
    })
    held.setClock(NOW + 10 * 60_000)
    if (hasFreshReading) {
      held.readInactive('b', 10, NOW + 7 * DAY)
    }
    const readOther = vi.spyOn(held.rateLimits, 'readOtherAccounts')
    await held.stop(SESSION, NOW + 3 * HOUR, NOW + 9 * 60_000)
    held.enable()
    await held.sweep()
    expect(readOther).not.toHaveBeenCalled()
    await held.dispose()
    open = undefined
  }

  const endedPlan = (open = await createRenewalRig('claude', ['a', 'b'], 'a', {
    'v1:m:b:all': NOW + DAY
  }))
  endedPlan.updateSettings({
    accountFallbackCooldowns: { claude: { 'v1:m:b:all': NOW + 5 * HOUR } }
  })
  endedPlan.setClock(NOW + 10 * 60_000)
  endedPlan.readInactive('b', 10, NOW + 7 * DAY, NOW - 1000)
  const readOtherPlan = vi.spyOn(endedPlan.rateLimits, 'readOtherAccounts')
  await endedPlan.stop(SESSION, NOW + 3 * HOUR, NOW + 9 * 60_000)
  endedPlan.enable()
  await endedPlan.sweep()
  expect(readOtherPlan).toHaveBeenCalledWith('claude', new Set(['b']))
})

it('skips usage reads during a 24h hold under a longer explicit skip and resumes reads after 24h', async () => {
  const t = (open = await createRenewalRig('claude', ['a', 'b'], 'a', {
    'v1:m:b:all': NOW + 7 * DAY
  }))
  t.updateSettings({
    accountFallbackCooldowns: { claude: { 'v1:m:b:all': NOW + 5 * HOUR } }
  })
  recordNoSubscriptionCooldown(
    'claude',
    'b',
    NOW,
    NOW,
    { settings: t.settings, saveState: t.updateSettings },
    true
  )
  expect(t.marks()?.['v1:m:b:all']).toBe(NOW + 7 * DAY)
  expect(t.settings().accountFallbackCooldowns?.claude?.['v1:m:b:all']).toBe(NOW + DAY + 5 * HOUR)

  // Before 24h: pinned by the hold despite the longer 7d explicit end, so no usage read.
  t.setClock(NOW + 10 * 60_000)
  t.readInactive('b', 10, NOW + 7 * DAY)
  const readOther = vi.spyOn(t.rateLimits, 'readOtherAccounts')
  await t.stop(SESSION, NOW + 3 * HOUR, NOW + 9 * 60_000)
  t.enable()
  await t.sweep()
  expect(readOther).not.toHaveBeenCalled()

  // After 24h while the 7d explicit skip still runs: reads resume.
  t.setClock(NOW + DAY + 10 * 60_000)
  t.readInactive('b', 10, NOW + 7 * DAY, NOW + DAY - 1000)
  await t.stop(SESSION, NOW + DAY + 3 * HOUR, NOW + DAY + 9 * 60_000, false, 'after-hold')
  await t.sweep()
  expect(readOther).toHaveBeenCalledWith('claude', new Set(['b']))
})

it('does not treat a 1ms-bumped explicit 5h limit as a hold at the same millisecond', async () => {
  const t = (open = await createRenewalRig('claude', ['a', 'b'], 'a', {}))
  const t0 = NOW + 10 * 60_000
  t.setClock(t0)
  const patch = fbCd.applyManagedCooldownUpdates(
    t.settings(),
    'claude',
    {
      explicit: { 'v1:m:b:all': t0 + 5 * HOUR },
      guessed: {},
      refusedAt: { 'v1:m:b:all': t0 }
    },
    t0
  )!
  expect(patch.accountCooldowns.claude?.['v1:m:b:all']).toBe(t0 + 5 * HOUR)
  expect(patch.accountFallbackCooldowns.claude?.['v1:m:b:all']).toBe(t0 + 5 * HOUR + 1)
  t.updateSettings(patch)
  t.readInactive('b', 10, NOW + 7 * DAY, t0 - 1000)
  const readOther = vi.spyOn(t.rateLimits, 'readOtherAccounts')
  await t.stop(SESSION, t0 + 3 * HOUR, t0 - 1000)
  t.enable()
  await t.sweep()
  expect(readOther).toHaveBeenCalledWith('claude', new Set(['b']))
})
