import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { publishSystemResume } from '../../power/system-power-lifecycle'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { INACTIVE_CODEX_SKIPPED_HOME_RETRY_MS } from './inactive-codex-reset-plan'
import { RateLimitService } from './rate-limit-service'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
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
    failureKind?: NonNullable<ProviderRateLimits['usageMetadata']>['failureKind']
    loginIdentity?: string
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
      readingAccount: { accountId, runtime: 'host', wslDistro: null },
      ...(options.failureKind ? { failureKind: options.failureKind } : {}),
      ...(options.loginIdentity ? { loginIdentity: options.loginIdentity } : {})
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

it('does not consume the reset watermark when an account switch cancels an in-flight reset probe', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b')])
  let attempt = 0
  const firstProbe = Promise.withResolvers<ProviderRateLimits>()

  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    attempt += 1
    if (attempt === 1) {
      return Promise.resolve(
        makeCodexReading('acct-b', {
          session: { usedPercent: 100, resetsAt: START + 6 * MINUTE }
        })
      )
    }
    if (attempt === 2) {
      options?.signal?.addEventListener('abort', () => {
        firstProbe.resolve(makeCodexReading('acct-b', { status: 'error', error: 'aborted' }))
      })
      return firstProbe.promise
    }
    return Promise.resolve(
      makeCodexReading('acct-b', {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })

  await service.fetchInactiveCodexAccountsOnOpen(true)
  service.start({ fetchImmediately: false })

  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(attempt).toBe(2)

  // Account switch discards running inactive reads while acct-b remains inactive.
  await service.refreshForCodexAccountChange('acct-a', undefined, { skipFetch: true })
  await vi.advanceTimersByTimeAsync(INACTIVE_CODEX_PROBE_STAGGER_MS)
  expect(attempt).toBe(3)
  const rowB = (await service.getState()).inactiveCodexAccounts.find(
    (item) => item.accountId === 'acct-b'
  )
  expect(rowB?.rateLimits?.session?.usedPercent).toBe(0)
})

it('retries a skipped home with bounded backoff without consuming the reset watermark', async () => {
  let ready = false
  let resolveHomeCalls = 0
  const account: InactiveCodexAccountInfo = {
    id: 'acct-wsl',
    readingAccount: { accountId: 'acct-wsl', runtime: 'wsl', wslDistro: 'Ubuntu' },
    resolveHome: (): InactiveCodexHome => {
      resolveHomeCalls += 1
      return ready
        ? { kind: 'ready', managedHomePath: '/fixture/codex/acct-wsl' }
        : { kind: 'skip' }
    }
  }
  service.setInactiveCodexAccountsResolver(() => [account])
  service.setCodexAccountCooldownsResolver(() => ({
    'v1:m:acct-wsl:x.w.300': START + 6 * MINUTE
  }))

  const probed: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    probed.push(id)
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })

  service.start({ fetchImmediately: false })
  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(resolveHomeCalls).toBe(1)
  expect(probed).toEqual([])

  // Bounded backoff: must not spin resolveHome() before the retry delay elapses.
  await vi.advanceTimersByTimeAsync(INACTIVE_CODEX_SKIPPED_HOME_RETRY_MS - 1)
  expect(resolveHomeCalls).toBe(1)
  expect(probed).toEqual([])

  // Once home becomes ready, the next retry probes and succeeds without looping.
  ready = true
  await vi.advanceTimersByTimeAsync(1)
  expect(resolveHomeCalls).toBe(2)
  expect(probed).toEqual(['acct-wsl'])

  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect(probed).toEqual(['acct-wsl'])
})

it('keeps retained unexpired windows scheduled after a transient error reading without retrying the failed reset', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b')])
  let call = 0
  const callTimes: number[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation(() => {
    call += 1
    callTimes.push(Date.now())
    if (call === 1) {
      return Promise.resolve(
        makeCodexReading('acct-b', {
          session: { usedPercent: 100, resetsAt: START + 6 * MINUTE },
          weekly: { usedPercent: 90, resetsAt: START + 20 * MINUTE }
        })
      )
    }
    if (call === 2) {
      return Promise.resolve(
        makeCodexReading('acct-b', { status: 'error', error: 'temporary timeout' })
      )
    }
    return Promise.resolve(
      makeCodexReading('acct-b', {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE },
        weekly: { usedPercent: 0, resetsAt: Date.now() + 10_080 * MINUTE }
      })
    )
  })

  await service.fetchInactiveCodexAccountsOnOpen(true)
  callTimes.length = 0
  service.start({ fetchImmediately: false })

  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(callTimes).toHaveLength(1)
  const midRow = (await service.getState()).inactiveCodexAccounts.find(
    (item) => item.accountId === 'acct-b'
  )
  expect(midRow?.rateLimits?.status).toBe('error')
  expect(midRow?.rateLimits?.weekly?.resetsAt).toBe(START + 20 * MINUTE)

  // Must not retry the failed session reset before the retained weekly reset passes.
  await vi.advanceTimersByTimeAsync(14 * MINUTE - 1)
  expect(callTimes).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(1)
  expect(callTimes).toHaveLength(2)
  const finalRow = (await service.getState()).inactiveCodexAccounts.find(
    (item) => item.accountId === 'acct-b'
  )
  expect(finalRow?.rateLimits?.status).toBe('ok')
  expect(finalRow?.rateLimits?.weekly?.usedPercent).toBe(0)
})

it('preserves a later weekly reset after a >30m-old reading fails with a windowless error and clears on eviction or login change', async () => {
  service.setInactiveCodexAccountsResolver(() => [
    makeAccount('acct-b'),
    makeAccount('acct-c'),
    makeAccount('acct-d')
  ])
  let phase: 'seed' | 'fail' | 'recover' = 'seed'
  const probed: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    probed.push(id)
    if (phase === 'seed') {
      return Promise.resolve(
        makeCodexReading(id, {
          session: { usedPercent: 100, resetsAt: START + 40 * MINUTE },
          weekly: { usedPercent: 95, resetsAt: START + 90 * MINUTE },
          loginIdentity: `${id}@example.com`
        })
      )
    }
    if (phase === 'fail') {
      return Promise.resolve(
        makeCodexReading(id, {
          status: 'error',
          error: 'network error',
          loginIdentity: id === 'acct-c' ? 'other-user@example.com' : `${id}@example.com`
        })
      )
    }
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 0, resetsAt: Date.now() + 300 * MINUTE },
        weekly: { usedPercent: 0, resetsAt: Date.now() + 10_080 * MINUTE },
        loginIdentity: `${id}@example.com`
      })
    )
  })

  const seed = service.fetchInactiveCodexAccountsOnOpen(true)
  await vi.advanceTimersByTimeAsync(2 * INACTIVE_CODEX_PROBE_STAGGER_MS)
  await seed
  probed.length = 0
  phase = 'fail'
  service.start({ fetchImmediately: false })

  // All readings are >30m old at +40m, so applyStalePolicy drops windows on error.
  const toSession = START + 40 * MINUTE + SETTLE_MS - Date.now()
  await vi.advanceTimersByTimeAsync(toSession + 2 * INACTIVE_CODEX_PROBE_STAGGER_MS)
  expect(probed).toEqual(['acct-b', 'acct-c', 'acct-d'])
  const midB = (await service.getState()).inactiveCodexAccounts.find(
    (item) => item.accountId === 'acct-b'
  )
  expect(midB?.rateLimits?.status).toBe('error')
  expect(midB?.rateLimits?.weekly).toBeNull()

  // Evict acct-d so its remembered weekly reset must clear alongside acct-c's loginIdentity change.
  service.evictInactiveCodexCache('acct-d')

  phase = 'recover'
  const toWeekly = START + 90 * MINUTE + SETTLE_MS - Date.now()
  await vi.advanceTimersByTimeAsync(toWeekly - 1)
  expect(probed).toEqual(['acct-b', 'acct-c', 'acct-d'])

  await vi.advanceTimersByTimeAsync(1 + 2 * INACTIVE_CODEX_PROBE_STAGGER_MS)
  expect(probed).toEqual(['acct-b', 'acct-c', 'acct-d', 'acct-b'])
})

it('stops readOtherAccounts when a joined reset probe for a requested account is rate-limited, but continues for unrelated accounts', async () => {
  service.setInactiveCodexAccountsResolver(() => [makeAccount('acct-b'), makeAccount('acct-c')])
  service.setCodexAccountCooldownsResolver(() => ({
    'v1:m:acct-b:x.w.300': START + 6 * MINUTE
  }))

  const probeB = Promise.withResolvers<ProviderRateLimits>()
  const calls: string[] = []
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    calls.push(id)
    if (id === 'acct-b') {
      return probeB.promise
    }
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 10, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })

  service.start({ fetchImmediately: false })
  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(calls).toEqual(['acct-b'])

  // Joined account acct-b is in the requested set and answers 429: stop before probing acct-c.
  const switchRead = service.readOtherAccounts('codex', new Set(['acct-b', 'acct-c']))
  probeB.resolve(
    makeCodexReading('acct-b', {
      status: 'error',
      error: 'rate limited',
      failureKind: 'rate-limited'
    })
  )
  await vi.advanceTimersByTimeAsync(INACTIVE_CODEX_PROBE_STAGGER_MS)
  await switchRead
  expect(calls).toEqual(['acct-b'])

  // Advance past switchRead refetch limit and acct-b's 429 refusal, then trigger a new reset for acct-b
  // while requesting ONLY acct-c: acct-b's 429 must not stop acct-c.
  await vi.advanceTimersByTimeAsync(35 * MINUTE)
  const probeB2 = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchCodexRateLimits).mockImplementation((options) => {
    const id = options?.readingAccount?.accountId ?? 'unknown'
    calls.push(id)
    if (id === 'acct-b') {
      return probeB2.promise
    }
    return Promise.resolve(
      makeCodexReading(id, {
        session: { usedPercent: 15, resetsAt: Date.now() + 300 * MINUTE }
      })
    )
  })
  const nextReset = Date.now() + 6 * MINUTE
  service.setCodexAccountCooldownsResolver(() => ({ 'v1:m:acct-b:x.w.300': nextReset }))
  await vi.advanceTimersByTimeAsync(6 * MINUTE + SETTLE_MS)
  expect(calls).toEqual(['acct-b', 'acct-b'])

  const switchReadOnlyC = service.readOtherAccounts('codex', new Set(['acct-c']))
  probeB2.resolve(
    makeCodexReading('acct-b', {
      status: 'error',
      error: 'rate limited',
      failureKind: 'rate-limited'
    })
  )
  await vi.advanceTimersByTimeAsync(INACTIVE_CODEX_PROBE_STAGGER_MS)
  await switchReadOnlyC
  expect(calls).toEqual(['acct-b', 'acct-b', 'acct-c'])
})
