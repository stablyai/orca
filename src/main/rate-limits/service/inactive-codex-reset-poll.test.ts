import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { publishSystemResume, publishSystemSuspend } from '../../power/system-power-lifecycle'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import {
  INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW,
  pruneExpiredCodexAccountCooldowns
} from './inactive-codex-reset-poll'
import { RateLimitService } from './rate-limit-service'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  MAX_POLL_MS,
  MIN_REFETCH_MS,
  type InactiveCodexAccountInfo
} from './service-types'

vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: () => Promise.resolve(false)
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({
  hasMiniMaxApiKey: () => Promise.resolve(false)
}))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({
  hasZcodePlanApiKey: () => Promise.resolve(false)
}))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({
  hasDeepSeekApiKey: () => Promise.resolve(false)
}))

const START = Date.parse('2026-11-22T12:00:00Z')
const MINUTE = 60_000
const SETTLE_MS = 15_000

function makeCodexReading(
  accountId: string,
  options: {
    updatedAt?: number
    session?: { usedPercent: number; resetsAt: number | null } | null
    weekly?: { usedPercent: number; resetsAt: number | null } | null
    status?: ProviderRateLimits['status']
    error?: string | null
  } = {}
): ProviderRateLimits {
  return {
    provider: 'codex',
    status: options.status ?? 'ok',
    updatedAt: options.updatedAt ?? Date.now(),
    session: options.session
      ? {
          usedPercent: options.session.usedPercent,
          windowMinutes: 300,
          resetsAt: options.session.resetsAt,
          resetDescription: null
        }
      : null,
    weekly: options.weekly
      ? {
          usedPercent: options.weekly.usedPercent,
          windowMinutes: 10080,
          resetsAt: options.weekly.resetsAt,
          resetDescription: null
        }
      : null,
    error: options.error ?? null,
    usageMetadata: {
      readingAccount: { accountId, runtime: 'host', wslDistro: null }
    }
  }
}

function makeAccount(id: string, signedOut = false): InactiveCodexAccountInfo {
  return {
    id,
    ...(signedOut ? { signedOut: true } : {}),
    readingAccount: { accountId: id, runtime: 'host', wslDistro: null },
    resolveHome: () => ({ kind: 'ready', managedHomePath: `/fixture/codex/${id}` })
  }
}

let service: RateLimitService

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  publishSystemResume()
  vi.mocked(fetchCodexRateLimits).mockReset()
  service = new RateLimitService()
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'codex' ? 'enabled' : 'disabled'
  )
})

afterEach(() => {
  service.stop()
  publishSystemResume()
  vi.useRealTimers()
})

it('refreshes only the inactive Codex account whose session or weekly window reset and notifies listeners', async () => {
  const accounts = [makeAccount('acct-b'), makeAccount('acct-c')]
  service.setInactiveCodexAccountsResolver(() => accounts)

  const probed: string[] = []
  let phase: 'seed' | 'reset' = 'seed'
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    probed.push(id)
    if (phase === 'seed') {
      return Promise.resolve(
        id === 'acct-b'
          ? makeCodexReading(id, {
              session: { usedPercent: 100, resetsAt: START + 6 * MINUTE },
              weekly: { usedPercent: 40, resetsAt: START + 120 * MINUTE }
            })
          : makeCodexReading(id, {
              session: { usedPercent: 30, resetsAt: START + 60 * MINUTE },
              weekly: { usedPercent: 100, resetsAt: START + 12 * MINUTE }
            })
      )
    }
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE },
        weekly: { usedPercent: 0, resetsAt: Date.now() + 10_080 * MINUTE }
      })
    )
  })

  const seed = service.fetchInactiveCodexAccountsOnOpen(true)
  await vi.advanceTimersByTimeAsync(INACTIVE_CODEX_PROBE_STAGGER_MS)
  await seed
  expect(probed).toEqual(['acct-b', 'acct-c'])
  probed.length = 0
  phase = 'reset'

  let revisionCount = 0
  const publishedStates: number[] = []
  service.onUsageRevision(() => {
    revisionCount += 1
  })
  service.onStateChange((state) => {
    const row = state.rateLimits.inactiveCodexAccounts.find((item) => item.accountId === 'acct-b')
    if (row?.rateLimits?.session) {
      publishedStates.push(row.rateLimits.session.usedPercent)
    }
  })

  service.start({ fetchImmediately: false })

  const remainingToB = START + 6 * MINUTE + SETTLE_MS - Date.now()
  await vi.advanceTimersByTimeAsync(remainingToB - 1)
  expect(probed).toEqual([])

  await vi.advanceTimersByTimeAsync(1)
  expect(probed).toEqual(['acct-b'])
  expect(revisionCount).toBeGreaterThan(0)
  expect(publishedStates).toContain(0)

  const stateAfterB = await service.getState()
  const rowB = stateAfterB.inactiveCodexAccounts.find((item) => item.accountId === 'acct-b')
  const rowC = stateAfterB.inactiveCodexAccounts.find((item) => item.accountId === 'acct-c')
  expect(rowB?.rateLimits?.session?.usedPercent).toBe(0)
  expect(rowC?.rateLimits?.weekly?.usedPercent).toBe(100)
  const cachedObs = service.cachedAccountUsage('codex', true)
  expect(
    getObservedAccountUsage(cachedObs, { accountId: 'acct-b', runtime: 'host', wslDistro: null })
      ?.session?.usedPercent
  ).toBe(0)

  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  expect(probed).toEqual(['acct-b', 'acct-c'])
  const stateAfterC = await service.getState()
  expect(
    stateAfterC.inactiveCodexAccounts.find((item) => item.accountId === 'acct-c')?.rateLimits
      ?.weekly?.usedPercent
  ).toBe(0)
})

it('refreshes an inactive account when an active accountCooldowns.codex entry expires and prunes expired cooldowns', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b'), makeAccount('acct-c')])
  let settings: {
    accountCooldowns: { codex: Record<string, number> }
    accountFallbackCooldowns: { codex: Record<string, number> }
  } = {
    accountCooldowns: {
      codex: {
        'v1:m:acct-b:x.w.300': START + 6 * MINUTE,
        'v1:m:acct-b:x.w.10080': START + 60 * MINUTE,
        'v1:m:acct-c:all': START - 60 * MINUTE
      }
    },
    accountFallbackCooldowns: {
      codex: {
        'v1:m:acct-b:x.w.300': START + 6 * MINUTE
      }
    }
  }
  service.setCodexAccountCooldownsResolver(
    () => settings.accountCooldowns.codex,
    (accountId) => {
      const patch = pruneExpiredCodexAccountCooldowns(settings, accountId, Date.now())
      if (patch) {
        settings = {
          accountCooldowns: { codex: patch.accountCooldowns?.codex ?? {} },
          accountFallbackCooldowns: { codex: patch.accountFallbackCooldowns?.codex ?? {} }
        }
      }
    }
  )

  const probed: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    probed.push(id)
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 5, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })

  service.start({ fetchImmediately: false })

  // Ancient pre-start expired cooldown for acct-c must not trigger a boot probe.
  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS - 1)
  expect(probed).toEqual([])

  await vi.advanceTimersByTimeAsync(1)
  expect(probed).toEqual(['acct-b'])
  expect(settings.accountCooldowns.codex).toEqual({
    'v1:m:acct-b:x.w.10080': START + 60 * MINUTE,
    'v1:m:acct-c:all': START - 60 * MINUTE
  })
  expect(settings.accountFallbackCooldowns.codex).toEqual({})
})

it('runs simultaneous inactive resets strictly sequentially with stagger and enforces sleep-wake burst budget', async () => {
  const ids = ['acct-1', 'acct-2', 'acct-3', 'acct-4', 'acct-5', 'acct-6', 'acct-7']
  service.setInactiveCodexAccountsResolver(() => ids.map((id) => makeAccount(id)))
  const cooldowns: Record<string, number> = Object.fromEntries(
    ids.map((id) => [`v1:m:${id}:x.w.300`, START + 6 * MINUTE])
  )
  service.setCodexAccountCooldownsResolver(() => cooldowns)

  let inFlight = 0
  let maxInFlight = 0
  const events: { id: string; startedAt: number; endedAt: number }[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    const startedAt = Date.now()
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    const done = Promise.withResolvers<void>()
    setTimeout(done.resolve, 400)
    await done.promise
    inFlight -= 1
    const endedAt = Date.now()
    events.push({ id, startedAt, endedAt })
    return makeCodexReading(id, {
      session: { usedPercent: 0, resetsAt: endedAt + 300 * MINUTE }
    })
  })

  service.start({ fetchImmediately: false })

  // Sleep across all 7 resets (wall clock jumps while suspended), then wake up.
  await vi.advanceTimersByTimeAsync(MINUTE)
  publishSystemSuspend()
  vi.setSystemTime(Date.now() + 10 * MINUTE)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(events).toEqual([])

  publishSystemResume()
  await vi.advanceTimersByTimeAsync(20_000)

  expect(maxInFlight).toBe(1)
  expect(events).toHaveLength(INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW)
  for (let i = 1; i < events.length; i += 1) {
    expect(events[i].startedAt - events[i - 1].endedAt).toBeGreaterThanOrEqual(
      INACTIVE_CODEX_PROBE_STAGGER_MS
    )
  }

  // Remaining accounts complete in the next budget window.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(maxInFlight).toBe(1)
  expect(events.map((event) => event.id)).toEqual(ids)
})

it('does not loop on failed probes or unchanged stale resetsAt, and reschedules on a newer resetsAt', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b')])
  let mode: 'seed' | 'throw' | 'stale' | 'fresh' = 'seed'
  let currentResetAt = START + 6 * MINUTE
  const calls: number[] = []

  vi.mocked(fetchCodexRateLimits).mockImplementation(() => {
    calls.push(Date.now())
    if (mode === 'seed') {
      return Promise.resolve(
        makeCodexReading('acct-b', {
          session: { usedPercent: 100, resetsAt: currentResetAt }
        })
      )
    }
    if (mode === 'throw') {
      return Promise.reject(new Error('offline'))
    }
    if (mode === 'stale') {
      return Promise.resolve(
        makeCodexReading('acct-b', {
          updatedAt: START,
          session: { usedPercent: 100, resetsAt: currentResetAt }
        })
      )
    }
    return Promise.resolve(
      makeCodexReading('acct-b', {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })

  await service.fetchInactiveCodexAccountsOnOpen(true)
  calls.length = 0
  mode = 'throw'
  service.start({ fetchImmediately: false })

  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(calls).toHaveLength(1)

  // Failed probe for the same resetsAt must not retry in a loop.
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(calls).toHaveLength(1)

  // A newer future resetsAt arrives via manual refresh, then returns a stale same resetsAt on reset.
  currentResetAt = Date.now() + 10 * MINUTE
  mode = 'seed'
  await service.fetchInactiveCodexAccountsOnOpen(true)
  calls.length = 0
  mode = 'stale'

  await vi.advanceTimersByTimeAsync(10 * MINUTE + SETTLE_MS)
  expect(calls).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(calls).toHaveLength(1)
})

it('bounds a moving near-reset timestamp by the minimum refetch floor', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b')])
  const calls: number[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation(() => {
    calls.push(Date.now())
    return Promise.resolve(
      makeCodexReading('acct-b', {
        session: { usedPercent: 100, resetsAt: Date.now() + 1_000 }
      })
    )
  })

  await service.fetchInactiveCodexAccountsOnOpen(true)
  calls.length = 0
  service.start({ fetchImmediately: false })

  await vi.advanceTimersByTimeAsync(MIN_REFETCH_MS - 1)
  expect(calls).toEqual([])

  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveLength(1)
})

it('excludes the active account when it becomes active before reset and tracks the outgoing account', async () => {
  let inactiveIds = ['acct-b']
  service.setInactiveCodexAccountsResolver(() => inactiveIds.map((id) => makeAccount(id)))
  service.setCodexHomePathResolver(() => ({
    kind: 'ready',
    codexHomePath: '/fixture/codex/acct-a',
    readingAccount: { accountId: 'acct-a', runtime: 'host', wslDistro: null }
  }))

  const probed: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    probed.push(id)
    if (id === 'acct-a' && Date.now() === START) {
      return Promise.resolve(
        makeCodexReading('acct-a', {
          session: { usedPercent: 100, resetsAt: START + 10 * MINUTE }
        })
      )
    }
    if (id === 'acct-b' && Date.now() === START) {
      return Promise.resolve(
        makeCodexReading('acct-b', {
          session: { usedPercent: 100, resetsAt: START + 6 * MINUTE }
        })
      )
    }
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })

  await service.refreshCodexForTarget()
  await service.fetchInactiveCodexAccountsOnOpen(true)
  probed.length = 0
  service.start({ fetchImmediately: false })

  // Before acct-b resets, switch acct-b to active and acct-a to inactive.
  await vi.advanceTimersByTimeAsync(4 * MINUTE)
  inactiveIds = ['acct-a']
  await service.refreshForCodexAccountChange('acct-a', undefined, { skipFetch: true })

  // acct-b's old reset passes: must not run an inactive refresh for acct-b.
  await vi.advanceTimersByTimeAsync(3 * MINUTE)
  expect(probed).toEqual([])

  // acct-a's saved reading (moved to inactive cache on switch) resets at START + 10m + 15s.
  await vi.advanceTimersByTimeAsync(3 * MINUTE + SETTLE_MS)
  expect(probed).toEqual(['acct-a'])
})

it('skips accounts that were removed or signed out before the reset timer fires', async () => {
  let accounts = [makeAccount('acct-removed'), makeAccount('acct-signed-out')]
  service.setInactiveCodexAccountsResolver(() => accounts)
  service.setCodexAccountCooldownsResolver(() => ({
    'v1:m:acct-removed:x.w.300': START + 6 * MINUTE,
    'v1:m:acct-signed-out:x.w.300': START + 6 * MINUTE
  }))

  const probed: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    probed.push(id)
    return Promise.resolve(makeCodexReading(id))
  })

  service.start({ fetchImmediately: false })
  await vi.advanceTimersByTimeAsync(3 * MINUTE)

  // Live state changes before timer fires: acct-removed deleted, acct-signed-out signed out.
  accounts = [makeAccount('acct-signed-out', true)]

  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(probed).toEqual([])
})

it('coalesces concurrent fetchInactiveCodexAccountsOnOpen with an in-flight reset probe without double-spawning', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b'), makeAccount('acct-c')])
  service.setCodexAccountCooldownsResolver(() => ({
    'v1:m:acct-b:x.w.300': START + 6 * MINUTE
  }))

  const probeB = Promise.withResolvers<ProviderRateLimits>()
  const calls: string[] = []
  let activeProbes = 0
  let maxConcurrent = 0
  vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    calls.push(id)
    activeProbes += 1
    maxConcurrent = Math.max(maxConcurrent, activeProbes)
    try {
      if (id === 'acct-b') {
        return await probeB.promise
      }
      return makeCodexReading(id, {
        session: { usedPercent: 10, resetsAt: Date.now() + 300 * MINUTE }
      })
    } finally {
      activeProbes -= 1
    }
  })

  service.start({ fetchImmediately: false })
  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(calls).toEqual(['acct-b'])

  // User clicks manual Refresh while acct-b's reset probe is still in-flight.
  const manualRefresh = service.fetchInactiveCodexAccountsOnOpen(true)
  expect(calls).toEqual(['acct-b'])
  expect(maxConcurrent).toBe(1)

  probeB.resolve(
    makeCodexReading('acct-b', {
      session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE }
    })
  )
  await vi.advanceTimersByTimeAsync(INACTIVE_CODEX_PROBE_STAGGER_MS)
  await manualRefresh

  expect(calls).toEqual(['acct-b', 'acct-c'])
  expect(maxConcurrent).toBe(1)
})

it('does not spawn a duplicate probe when popover refresh is already running across a reset boundary', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b')])
  service.setCodexAccountCooldownsResolver(() => ({
    'v1:m:acct-b:x.w.300': START + 6 * MINUTE
  }))

  const popoverProbe = Promise.withResolvers<ProviderRateLimits>()
  const calls: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    calls.push(id)
    return popoverProbe.promise
  })

  service.start({ fetchImmediately: false })
  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS - 1_000)

  const openFetch = service.fetchInactiveCodexAccountsOnOpen(false)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(calls).toEqual(['acct-b'])

  popoverProbe.resolve(
    makeCodexReading('acct-b', {
      updatedAt: Date.now(),
      session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE }
    })
  )
  await openFetch
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(calls).toEqual(['acct-b'])
})

it('cancels pending timers on stop, respects disabled Codex policy, and clamps distant future resets without firing early', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b')])
  let cooldowns: Record<string, number> = {
    'v1:m:acct-b:x.w.300': START + MAX_POLL_MS + 10 * MINUTE
  }
  service.setCodexAccountCooldownsResolver(() => cooldowns)

  const calls: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    calls.push(id)
    return Promise.resolve(makeCodexReading(id))
  })

  service.start({ fetchImmediately: false })

  // A >24.8-day timestamp must not overflow setTimeout and fire early.
  await vi.advanceTimersByTimeAsync(MIN_REFETCH_MS)
  expect(calls).toEqual([])

  // Disabling Codex disarms the scheduler even when a near reset passes.
  cooldowns = { 'v1:m:acct-b:x.w.300': Date.now() + 6 * MINUTE }
  service.syncInactiveCodexResetSchedule()
  service.setProviderUsagePolicyResolver(() => 'disabled')
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(calls).toEqual([])

  // Re-enabling catches up the missed reset once, and stop() cancels any subsequent timer.
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'codex' ? 'enabled' : 'disabled'
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toEqual(['acct-b'])

  cooldowns = { 'v1:m:acct-b:x.w.300': Date.now() + 6 * MINUTE }
  service.syncInactiveCodexResetSchedule()
  service.stop()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(calls).toEqual(['acct-b'])
})
