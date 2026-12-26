import { afterEach, expect, it, vi } from 'vitest'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'
import { makeReading } from './automatic-switch.test-fixture'
import { createAccountRecoveryDeps } from '../../runtime/agent-session/installation/account-recovery-turn-feed'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

let open: Awaited<ReturnType<typeof createRenewalRig>>
let stop: (() => void) | undefined
afterEach(async () => {
  stop?.()
  vi.useRealTimers()
  vi.restoreAllMocks()
  await open?.dispose()
  installClaudeProfileRouter(undefined)
})

async function start(p: 'claude' | 'codex', current = 'b', reset = NOW) {
  const t = (open = await createRenewalRig(p, ['a', 'b', 'c'], 'a', { a: reset }))
  await t.select(current, () => {})
  const usage = t.rateLimits
  const parts = usage['parts']
  const cache = p === 'claude' ? parts.inactiveClaude.cache : parts.inactiveCodex.cache
  let busy = false
  const changed = () => parts.publisher.push()
  const put = (id: string, used: number, at = NOW, source = id, fable = 0) => {
    const reading = makeReading(p, source, { updatedAt: at, weekly: [used, NOW + HOUR] })
    cache.set(id, { ...reading, fableWeekly: { ...reading.weekly!, usedPercent: fable } })
  }
  const read = vi.fn(async (id?: string) => {
    if (id) {
      put(id, 8, Date.now())
      changed()
    }
  })
  vi.spyOn(usage, 'fetchInactiveClaudeAccountsOnOpen').mockImplementation(async (_, __, id) =>
    read(id)
  )
  vi.spyOn(usage, 'fetchInactiveCodexAccountsOnOpen').mockImplementation(async (_, id) => read(id))
  const bind = () => {
    stop?.()
    stop = createAccountRecoveryDeps(t.settings, () => usage, t.updateSettings, {
      rateLimitsSource: { usageRateLimits: () => usage, onRateLimits: new Set() },
      selection: (provider) =>
        provider === p
          ? { accountMutationIdle: () => !busy, selectHostAccountIfIdle: t.select }
          : undefined
    }).subscribeFallbackCooldownUsageRecovery()
  }
  await t.attachOn('session-kept', current)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(NOW)
  return {
    t,
    put,
    changed,
    bind,
    read,
    setBusy: (value: boolean) => {
      busy = value
    }
  }
}

it.each(['claude', 'codex'] as const)(
  'reads just the reset login on %s, then holds after a real refusal across restart',
  async (p) => {
    const { t, read, bind, changed, put } = await start(p, 'b', NOW + 1000)
    const fence = t.record('session-kept').lease.runtimeFence
    bind()
    await vi.advanceTimersByTimeAsync(1001)
    vi.useRealTimers()
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 1100)
    await eventually(() => expect(t.active()).toBe('a'))
    expect(t.settings().accountReturnChecks?.[p]?.a?.returned).toBeGreaterThanOrEqual(NOW + 1000)
    expect(read.mock.calls).toEqual([['a']])
    expect(t.record('session-kept').lease.runtimeFence).toBe(fence)
    await t.stop(HOST_TEST_SESSION, NOW + HOUR, NOW + 1200)
    t.setClock(NOW + 1500)
    t.enable()
    await t.sweep()
    expect(t.active()).toBe('b')
    stop?.()
    await t.restart()
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 2 * HOUR)
    put('a', 5, NOW + 2 * HOUR)
    bind()
    changed()
    expect(t.moves).toEqual(['b', 'a', 'b'])
    expect(read).toHaveBeenCalledTimes(1)
  }
)

it('checks every window and attribution, then takes the first usable higher login when idle', async () => {
  const { t, put, bind, changed, setBusy } = await start('claude', 'c', NOW - HOUR)
  put('a', 100)
  put('b', 5, NOW, 'b', 100)
  bind()
  put('b', 5, NOW - HOUR / 2)
  changed()
  put('b', 5, NOW, 'c')
  changed()
  setBusy(true)
  put('b', 5)
  changed()
  vi.useRealTimers()
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  expect(t.active()).toBe('c')
  setBusy(false)
  changed()
  await eventually(() => expect(t.active()).toBe('b'))
  expect(t.moves).toEqual(['c', 'b'])
})

it('catches up once after a closed reset, even across further restarts', async () => {
  const { t, bind, read, changed } = await start('codex')
  read.mockResolvedValue(undefined)
  bind()
  changed()
  bind()
  expect(read.mock.calls).toEqual([['a']])
  expect(t.active()).toBe('b')
})
it('keeps a hand pick of the same account before reset', async () => {
  const { t, bind, read } = await start('claude', 'b', NOW + 1000)
  bind()
  t.updateSettings({
    activeClaudeManagedAccountIdsByRuntime: {
      host: 'b',
      wsl: {},
      hostPick: { by: 'person', id: 'b' }
    }
  })
  await vi.advanceTimersByTimeAsync(1001)
  expect(read).not.toHaveBeenCalled()
  expect(t.active()).toBe('b')
})
