import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchDevinRateLimits } from '../providers/devin/devin-usage-fetcher'
import { RateLimitService } from './rate-limit-service'
import { DEFERRED_STARTUP_ACTIVE_REFRESH_MS } from './service-types'

const { unavailable } = vi.hoisted(() => ({
  unavailable:
    (provider: ProviderRateLimits['provider']) => async (): Promise<ProviderRateLimits> => ({
      provider,
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'unavailable'
    })
}))

const devinAccounts = vi.hoisted(() => {
  let activeAccountId: string | null = 'account-a'
  const listeners = new Set<() => void>()
  return {
    setActive(next: string | null) {
      activeAccountId = next
      for (const listener of listeners) {
        listener()
      }
    },
    list(): { accounts: []; activeAccountId: string | null } {
      return { accounts: [], activeAccountId }
    },
    onChanged(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
})

vi.mock('../providers/devin/devin-usage-fetcher', () => ({
  fetchDevinRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: unavailable('claude')
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: unavailable('codex')
}))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: unavailable('opencode-go')
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({
  fetchKimiRateLimits: unavailable('kimi')
}))
vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: unavailable('minimax')
}))
vi.mock('../providers/grok/grok-fetcher', () => ({
  fetchGrokRateLimits: unavailable('grok')
}))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' as const })
}))
vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: unavailable('cursor')
}))
vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: async () => ({ status: 'missing' as const })
}))
vi.mock('../providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: unavailable('zcode')
}))
vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: unavailable('muse')
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({
  hasMiniMaxApiKey: async () => false
}))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({
  hasZcodePlanApiKey: async () => false
}))
vi.mock('../../managed-data-accounts/service', () => ({
  getManagedDataAccountService: () => devinAccounts
}))

const APP_ENVIRONMENT = Symbol.for('orca.host.appEnvironment')

const testApp: AppEnvironment = {
  getPath: () => '/tmp/orca-devin-usage',
  getAppPath: () => '/tmp/orca-devin-usage/app',
  getVersion: () => '0.0.0-test',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
}

function gate<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function devinReading(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'devin',
    session: { usedPercent, windowMinutes: 1440, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1_700_000_000_000,
    error: null,
    status: 'ok'
  }
}

let previousApp: AppEnvironment | null = null
let service: RateLimitService | undefined

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-01T12:00:00.000Z'))
  devinAccounts.setActive('account-a')
  vi.mocked(fetchDevinRateLimits).mockReset()
  vi.mocked(fetchDevinRateLimits).mockImplementation(() => {
    throw new Error('unexpected Devin usage fetch')
  })
  previousApp = hasAppEnvironment() ? getAppEnvironment() : null
  setAppEnvironment(testApp)
})

afterEach(() => {
  service?.stop()
  service = undefined
  vi.useRealTimers()
  if (previousApp) {
    setAppEnvironment(previousApp)
  } else {
    Reflect.deleteProperty(globalThis, APP_ENVIRONMENT)
  }
})

it('discards an in-flight Devin reading when the selected account changes', async () => {
  const signals: AbortSignal[] = []
  const started = gate<void>()
  const restarted = gate<void>()
  const previous = gate<ProviderRateLimits>()
  const next = gate<ProviderRateLimits>()
  vi.mocked(fetchDevinRateLimits)
    .mockImplementationOnce((signal: AbortSignal) => {
      signals.push(signal)
      started.resolve()
      return previous.promise
    })
    .mockImplementationOnce((signal: AbortSignal) => {
      signals.push(signal)
      restarted.resolve()
      return next.promise
    })

  service = new RateLimitService()
  service.start({ fetchImmediately: false })
  const pending = service.refresh()
  await started.promise

  devinAccounts.setActive('account-b')
  expect(signals[0]?.aborted).toBe(true)
  previous.resolve(devinReading(91))
  await restarted.promise

  expect((await service.getState()).devin).toBeNull()
  expect(signals[1]?.aborted).toBe(false)

  next.resolve(devinReading(12))
  await expect(pending).resolves.toMatchObject({ devin: { session: { usedPercent: 12 } } })
  expect(vi.mocked(fetchDevinRateLimits)).toHaveBeenCalledTimes(2)
})

it('clears the previous Devin quota before a deferred restart fetch after an account switch', async () => {
  vi.mocked(fetchDevinRateLimits)
    .mockResolvedValueOnce(devinReading(91))
    .mockResolvedValueOnce(devinReading(12))

  const runningService = new RateLimitService()
  service = runningService
  runningService.start({ fetchImmediately: false })
  await expect(runningService.refresh()).resolves.toMatchObject({
    devin: { session: { usedPercent: 91 } }
  })

  runningService.stop()
  const [, , generation] = runningService.getAccountRefreshGenerations()
  devinAccounts.setActive('account-b')
  runningService.addUsageViewer()
  runningService.start({ fetchImmediately: false })

  expect((await runningService.getState()).devin).toBeNull()
  expect(runningService.getAccountRefreshGenerations()[2]).toBe(generation + 1)
  expect(fetchDevinRateLimits).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(DEFERRED_STARTUP_ACTIVE_REFRESH_MS)
  await vi.waitFor(async () => {
    expect((await runningService.getState()).devin?.session?.usedPercent).toBe(12)
  })
})
