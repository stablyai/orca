import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { afterEach, expect, it, vi } from 'vitest'
import type * as telemetryClient from '../../telemetry/client'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../telemetry/client', async (original) => ({
  ...(await original<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: async () => null
}))
vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async () => {
    throw new Error('offline')
  }
}))

const DAY = 24 * HOUR
const UNTIL = NOW + DAY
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

it.each(['codex', 'claude'] as const)(
  'moves ten late %s chats once from A past spent B in priority order',
  async (provider) => {
    const t = await start(provider, ['a', 'c', 'b', 'd'], 'b', { 'v1:m:b:all': UNTIL })
    const ids = [SESSION, ...Array.from({ length: 9 }, (_, i) => `session-late-${i}`)]
    for (const id of ids.slice(1)) {
      await t.attachOn(id, 'a')
    }
    const threads = ids.map((id) => t.thread(id))
    for (const id of ids) {
      await t.stop(id, NOW + HOUR, NOW)
    }
    await t.select('b', () => {})
    t.enable()
    await t.sweep()
    expect(t.moves).toEqual(['b', 'c'])
    // The host admits two continuations per pass.
    for (let pass = 0; pass < 5; pass++) {
      await t.sweep()
    }
    await eventually(() => expect(ids.map((id) => t.sends(id))).toEqual(Array(10).fill(1)))
    await t.sweep()
    expect(ids.map((id) => t.thread(id))).toEqual(threads)
    expect(ids.map((id) => t.sends(id))).toEqual(Array(10).fill(1))
    expect(t.marks()).toEqual({ 'v1:m:a:all': NOW + HOUR, 'v1:m:b:all': UNTIL })
  }
)

it('reopens a chosen root after restart only for a spent destination, and never returns to A or B', async () => {
  const t = await start('codex', ['a', 'b', 'c'], 'a', {})
  t.setOpenWork(() => true)
  await t.stop(SESSION, NOW + HOUR, NOW)
  t.enable()
  await t.sweep()
  expect(t.moves).toEqual(['b'])
  expect(t.sends()).toBe(0)
  t.updateSettings({ accountCooldowns: { codex: { 'v1:m:b:all': UNTIL } } })
  await t.restart()
  await t.sweep()
  expect(t.moves).toEqual(['b', 'c'])
  await eventually(() => expect(t.sends()).toBe(1))
  await t.sweep()
  expect(t.sends()).toBe(1)
  expect(t.record().launchedAccount?.accountId).toBe('c')
})

it('releases the coordinator once when a late chat finds no usable account', async () => {
  const t = await start('codex', ['a', 'b', 'c'], 'b', { 'v1:m:b:all': UNTIL, 'v1:m:c:all': UNTIL })
  await t.select('b', () => {})
  t.setClock(NOW + 3000)
  await t.stop(SESSION, NOW + HOUR, NOW + 2000)
  t.enable()
  await t.sweep()
  await t.sweep()
  expect(t.moves).toEqual(['b'])
  expect(t.sends()).toBe(0)
  expect(
    tracked.filter((e) => e.event === 'automatic_account_switch_attempt').map((e) => e.props.reason)
  ).toEqual(['host_spent'])
  expect(
    await t.host.usageLimitContinue.awaitLimitSwitch(
      SESSION,
      agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
    )
  ).toBe('stays')
})

it.each([false, true])(
  'a waiting Fable chat lets Opus use A after reset, restart %s',
  async (restart) => {
    const t = await start('claude', ['a', 'b'], 'a', {
      'v1:m:b:c.fableWeekly': UNTIL,
      'v1:m:a:c.5h': NOW + 60000
    })
    await t.attachOn('session-fable', 'a', 'claude-fable-5')
    await t.attachOn('session-opus', 'b', 'claude-opus-4-8')
    await t.select('b', () => {})
    t.enable()
    await t.stop('session-fable', UNTIL, NOW + 100, 'fableWeekly')
    await t.sweep()
    t.setClock(NOW + 4000)
    await t.stop('session-opus', NOW + 4 * HOUR, NOW + 3000, '5h')
    await t.sweep()
    expect(t.moves).toEqual(['b'])
    if (restart) {
      await t.restart()
    }
    t.setClock(NOW + 400000)
    await t.sweep()
    await t.sweep()
    expect(t.moves).toEqual(['b', 'a'])
    await eventually(() => expect(t.sends('session-opus')).toBe(1))
    expect(t.sends('session-fable')).toBe(0)
  }
)

it('rechecks a late limit when the old process retires during selection', async () => {
  const t = await start('claude', ['a', 'b', 'c'], 'b', { 'v1:m:b:all': UNTIL })
  await t.select('b', () => {})
  const before = t.record().lease.runtimeFence
  await t.stop(SESSION, NOW + HOUR, NOW)
  t.lookup.mockImplementationOnce(async () => {
    await t.host.releaseOffAccount(SESSION, () => true)
    return t.launchHome()
  })
  t.enable()
  await t.sweep()
  expect(t.record().lease.runtimeFence).not.toBe(before)
  await t.sweep()
  expect(t.moves).toEqual(['b', 'c'])
  await eventually(() => expect(t.sends()).toBe(1))
})

it('continues a late Opus chat even when another late chat cannot use Fable on C', async () => {
  const t = await start('claude', ['a', 'b', 'c'], 'a', {
    'v1:m:b:all': UNTIL,
    'v1:m:c:c.fableWeekly': UNTIL
  })
  await t.attachOn('session-fable', 'a', 'claude-fable-5')
  await t.attachOn('session-opus', 'a', 'claude-opus-4-8')
  await t.select('b', () => {})
  await t.stop('session-fable', UNTIL, NOW + 100, 'fableWeekly')
  await t.stop('session-opus', NOW + HOUR, NOW + 200, '5h')
  await t.restart()
  t.enable()
  await t.sweep()
  await t.sweep()
  expect(t.moves).toEqual(['b', 'c'])
  await eventually(() => expect(t.sends('session-opus')).toBe(1))
  expect(t.sends('session-fable')).toBe(0)
})
