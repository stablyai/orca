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
  const read = vi.fn(async () => {
    throw new Error('offline')
  })
  vi.spyOn(usage, 'fetchInactiveClaudeAccountsOnOpen').mockImplementation(read)
  vi.spyOn(usage, 'fetchInactiveCodexAccountsOnOpen').mockImplementation(read)
  const select = vi.fn(t.select)
  const bind = () => {
    stop?.()
    stop = createAccountRecoveryDeps(t.settings, () => usage, t.updateSettings, {
      rateLimitsSource: { usageRateLimits: () => usage, onRateLimits: new Set() },
      selection: (provider) =>
        provider === p
          ? { accountMutationIdle: () => !busy, selectHostAccountIfIdle: select }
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
    select,
    cache,
    setBusy: (value: boolean) => {
      busy = value
    }
  }
}

it.each(['claude', 'codex'] as const)(
  'returns offline at a known %s reset, then a first refusal holds across restart',
  async (p) => {
    const { t, read, bind, changed, put } = await start(p, 'b', NOW + 1000)
    const fence = t.record('session-kept').lease.runtimeFence
    bind()
    await vi.advanceTimersByTimeAsync(999)
    expect(t.active()).toBe('b')
    await vi.advanceTimersByTimeAsync(2)
    vi.useRealTimers()
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 1100)
    await eventually(() => expect(t.active()).toBe('a'))
    expect(read).not.toHaveBeenCalled()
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
    expect(read).not.toHaveBeenCalled()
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

it('uses a passed reset once on reopening after the access token expired, never a guessed date', async () => {
  const { t, bind, read, cache, changed, select } = await start('claude', 'b', NOW + HOUR)
  const r = makeReading('claude', 'a', { updatedAt: NOW })
  cache.set('a', {
    ...r,
    status: 'error',
    usageMetadata: { ...r.usageMetadata, failureKind: 'delegated-refresh-required' }
  })
  vi.useRealTimers()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW + 8 * HOUR)
  bind()
  await eventually(() => expect(t.active()).toBe('a'))
  await t.select('b', () => {})
  clock.mockReturnValue(NOW + 16 * HOUR)
  bind()
  const guessed = { claude: { a: NOW + 14 * HOUR } }
  t.updateSettings({ accountCooldowns: guessed, accountFallbackCooldowns: guessed })
  changed()
  expect(select).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
})
it('kept numbers after a failed refresh veto a return until reset but cannot prove room', async () => {
  const { t, bind, put, cache, select, changed } = await start('claude', 'b', NOW + 1000)
  const failed = (used: number) => {
    put('a', used)
    cache.set('a', { ...cache.get('a')!, status: 'error' })
  }
  t.updateSettings({ accountCooldowns: {} })
  failed(5)
  bind()
  expect(select).not.toHaveBeenCalled()
  t.updateSettings({ accountCooldowns: { claude: { a: NOW + 1000 } } })
  failed(100)
  changed()
  await vi.advanceTimersByTimeAsync(HOUR - 1)
  expect(select).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2)
  vi.useRealTimers()
  vi.spyOn(Date, 'now').mockReturnValue(NOW + HOUR + 2)
  await eventually(() => expect(t.active()).toBe('a'))
})
it('waits for the last spent window, including the Fable week', async () => {
  const { t, bind, put, select } = await start('claude', 'b', NOW + 1000)
  put('a', 5, NOW, 'a', 100)
  bind()
  await vi.advanceTimersByTimeAsync(HOUR - 1)
  expect(select).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2)
  vi.useRealTimers()
  vi.spyOn(Date, 'now').mockReturnValue(NOW + HOUR + 2)
  await eventually(() => expect(t.active()).toBe('a'))
})
it.each([false, true])(
  'takes an early manual reset once, including a refused sign-in (%s)',
  async (refused) => {
    const { t, bind, select, put, cache, changed } = await start('claude', 'c', NOW + 48 * HOUR)
    t.updateSettings({ accountCooldowns: { claude: { 'v1:m:a:c.7d': NOW + 48 * HOUR } } })
    if (refused) {
      select.mockRejectedValueOnce(new Error('needs sign-in'))
    }
    bind()
    expect(select).not.toHaveBeenCalled()
    put('a', 0)
    const r = cache.get('a')!
    cache.set('a', { ...r, weekly: { ...r.weekly!, resetsAt: NOW + 168 * HOUR } })
    if (refused) {
      put('b', 5)
    }
    vi.useRealTimers()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW + 1000)
    changed()
    await eventually(() => expect(t.active()).toBe(refused ? 'b' : 'a'))
    if (!refused) {
      await t.select('b', () => {})
    }
    stop?.()
    await t.restart()
    bind()
    changed()
    clock.mockReturnValue(NOW + 50 * HOUR)
    changed()
    expect(select.mock.calls.map(([id]) => id)).toEqual(refused ? ['a', 'b'] : ['a'])
  }
)
it('an undated full Fable window still blocks last night’s reset', async () => {
  const { bind, put, cache, select } = await start('claude', 'b', NOW + HOUR)
  put('a', 5, NOW, 'a', 100)
  const r = cache.get('a')!
  cache.set('a', { ...r, fableWeekly: { ...r.fableWeekly!, resetsAt: null } })
  vi.setSystemTime(NOW + 8 * HOUR)
  bind()
  expect(select).not.toHaveBeenCalled()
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

it.each(['claude', 'codex'] as const)(
  'keeps a returned %s account available to new work but skips it for a message it refused',
  async (p) => {
    const { t, bind, changed, put } = await start(p, 'a', NOW - 1)
    vi.useRealTimers()
    vi.spyOn(Date, 'now').mockImplementation(t.now)
    const end = NOW + HOUR
    t.enable()
    await t.stop(HOST_TEST_SESSION, end, NOW, true)
    await t.sweep()
    await eventually(() => expect(t.sends()).toBe(1))
    await t.acceptLast(HOST_TEST_SESSION)
    t.setClock(NOW + 2000)
    put('a', 99, t.now())
    bind()
    changed()
    await eventually(() => expect(t.active()).toBe('a'))
    t.readLive(99, end)
    t.setClock(NOW + 4000)
    await t.stop(HOST_TEST_SESSION, end, NOW + 3000, true, 'second', true)
    await t.sweep()
    await eventually(() => expect(t.sends()).toBe(2))
    expect(t.record().launchedAccount?.accountId).toBe('c')
  }
)
