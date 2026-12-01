import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CopilotCliUserRead } from '../providers/copilot/copilot-cli-user-cache'
import {
  fetchCopilotRateLimits,
  type FetchCopilotRateLimitsOptions
} from '../providers/copilot/copilot-usage-fetcher'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitService } from './rate-limit-service'
import { MIN_REFETCH_MS } from './service-types'

const { unavailable, copilotDoubles } = vi.hoisted(() => ({
  unavailable:
    (provider: ProviderRateLimits['provider']) => async (): Promise<ProviderRateLimits> => ({
      provider,
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: null,
      status: 'unavailable'
    }),
  copilotDoubles: {
    readUser: vi.fn(async (): Promise<CopilotCliUserRead | null> => null),
    runCommand: vi.fn(async (_spec: ProcessSpec): Promise<ProcessResult> => ({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false
    }))
  }
}))

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: unavailable('opencode-go')
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({ fetchKimiRateLimits: vi.fn() }))
vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: unavailable('minimax')
}))
vi.mock('../providers/grok/grok-fetcher', () => ({
  fetchGrokRateLimits: vi.fn(unavailable('grok'))
}))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: unavailable('cursor')
}))
vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: async () => ({ status: 'missing' })
}))
vi.mock('../providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: unavailable('zcode')
}))
vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: unavailable('muse')
}))
vi.mock('../providers/copilot/copilot-usage-fetcher', async (importOriginal) => {
  const actual = await importOriginal<{
    fetchCopilotRateLimits: typeof fetchCopilotRateLimits
  }>()
  return {
    fetchCopilotRateLimits: vi.fn((options?: FetchCopilotRateLimitsOptions) =>
      actual.fetchCopilotRateLimits({
        readUser: () => copilotDoubles.readUser(),
        runCommand: (spec) => copilotDoubles.runCommand(spec),
        resolveCommand: async () => 'gh',
        resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
        resolveCwd: () => 'C:/tmp',
        ...options
      })
    )
  }
})
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const start = Date.parse('2026-11-22T12:00:00Z')
const observedAt = start - 60 * 60 * 1000
const throughCopilotFetcher = vi.mocked(fetchCopilotRateLimits).getMockImplementation()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.mocked(fetchActiveClaudeRateLimits).mockReset().mockImplementation(unavailable('claude'))
  vi.mocked(fetchCodexRateLimits).mockReset().mockImplementation(unavailable('codex'))
  vi.mocked(fetchKimiRateLimits).mockReset().mockImplementation(unavailable('kimi'))
  vi.mocked(fetchGrokRateLimits).mockReset().mockImplementation(unavailable('grok'))
  const copilot = vi.mocked(fetchCopilotRateLimits)
  copilot.mockReset()
  if (throughCopilotFetcher) {
    copilot.mockImplementation(throughCopilotFetcher)
  }
  copilotDoubles.readUser.mockReset().mockResolvedValue(null)
  copilotDoubles.runCommand.mockReset().mockResolvedValue({
    code: 1,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false
  })
})

afterEach(() => {
  vi.useRealTimers()
})

function cachedCopilotReading(): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: {
      usedPercent: 93.3,
      windowMinutes: 43_200,
      resetsAt: start + 86_400_000,
      resetDescription: null
    },
    weekly: null,
    updatedAt: observedAt,
    error: null,
    status: 'ok'
  }
}

it('does not query Copilot again while its check is fresh, and still shows the cache time', async () => {
  const copilot = vi.mocked(fetchCopilotRateLimits)
  const kimi = vi.mocked(fetchKimiRateLimits)
  copilot.mockImplementation(async () => cachedCopilotReading())
  const service = new RateLimitService()
  try {
    const refreshed = await service.refresh()
    expect(copilot).toHaveBeenCalledTimes(1)
    expect(kimi).toHaveBeenCalledTimes(1)
    expect(refreshed.copilot?.updatedAt).toBe(observedAt)

    vi.setSystemTime(start + 1_000)
    await service.refreshIfStale()
    await service.refreshIfStale()
    expect(copilot).toHaveBeenCalledTimes(1)
    expect(kimi).toHaveBeenCalledTimes(1)
    expect((await service.getState()).copilot?.updatedAt).toBe(observedAt)

    const manual = await service.refresh()
    expect(copilot).toHaveBeenCalledTimes(2)
    expect(kimi).toHaveBeenCalledTimes(2)
    expect(manual.copilot?.updatedAt).toBe(observedAt)

    vi.setSystemTime(start + 2_000)
    await service.refreshIfStale()
    await service.refreshIfStale()
    expect(copilot).toHaveBeenCalledTimes(2)
    expect(kimi).toHaveBeenCalledTimes(2)

    vi.setSystemTime(start + 2_000 + MIN_REFETCH_MS)
    const later = await service.refreshIfStale()
    expect(copilot).toHaveBeenCalledTimes(3)
    expect(kimi).toHaveBeenCalledTimes(3)
    expect(later.copilot?.updatedAt).toBe(observedAt)
  } finally {
    service.stop()
  }
})

it('still refetches another provider from its own updatedAt one second after a manual refresh', async () => {
  const copilot = vi.mocked(fetchCopilotRateLimits)
  const kimi = vi.mocked(fetchKimiRateLimits)
  copilot.mockImplementation(async () => cachedCopilotReading())
  kimi.mockImplementation(async () => ({
    provider: 'kimi',
    session: null,
    weekly: null,
    updatedAt: observedAt,
    error: null,
    status: 'ok'
  }))
  const service = new RateLimitService()
  try {
    await service.refresh()
    expect(copilot).toHaveBeenCalledTimes(1)
    expect(kimi).toHaveBeenCalledTimes(1)

    vi.setSystemTime(start + 1_000)
    await service.refreshIfStale()
    expect(kimi).toHaveBeenCalledTimes(2)
    expect(copilot).toHaveBeenCalledTimes(2)
  } finally {
    service.stop()
  }
})

it('drops a Copilot window that reset after the cache was stored and before this query', async () => {
  const retrievedAt = start - 60 * 60 * 1000
  const resetAt = new Date(start - 30 * 60 * 1000).toISOString()
  copilotDoubles.readUser.mockResolvedValue({
    payload: {
      login: 'cli-user',
      quota_reset_date: resetAt,
      quota_snapshots: {
        premium_interactions: {
          entitlement: 6500,
          remaining: 440,
          percent_remaining: 6.7,
          unlimited: false
        }
      }
    },
    configLogin: 'cli-user',
    retrievedAt,
    configRead: 'ok'
  })
  copilotDoubles.runCommand.mockResolvedValue({
    code: 0,
    signal: null,
    stdout: JSON.stringify({
      login: 'cli-user',
      copilot_plan: 'individual',
      quota_reset_date: '2026-12-01',
      quota_snapshots: {
        premium_interactions: {
          entitlement: 200,
          remaining: 80,
          percent_remaining: 40,
          unlimited: false
        }
      }
    }),
    stderr: '',
    timedOut: false
  })
  const service = new RateLimitService()
  try {
    const state = await service.refresh()
    expect(copilotDoubles.runCommand).toHaveBeenCalledTimes(1)
    expect(state.copilot?.updatedAt).toBe(start)
    expect(state.copilot?.updatedAt).not.toBe(retrievedAt)
    expect(state.copilot?.session?.usedPercent).toBe(60)
    expect(state.copilot?.status).toBe('ok')
  } finally {
    service.stop()
  }
})

it('publishes settled Grok before a still-running Copilot read', async () => {
  vi.useRealTimers()
  const copilot = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchCopilotRateLimits).mockReturnValueOnce(copilot.promise)
  vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce({
    provider: 'grok',
    session: { usedPercent: 66, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start,
    error: null,
    status: 'ok'
  })
  const service = new RateLimitService()
  const pending = service.refresh()
  try {
    const deadline = Date.now() + 5_000
    let mid = await service.getState()
    while (mid.grok?.session?.usedPercent !== 66) {
      if (Date.now() > deadline) {
        throw new Error('Grok was not published while Copilot was still running')
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
      mid = await service.getState()
    }
    expect(mid.copilot?.status).not.toBe('ok')
    copilot.resolve({
      provider: 'copilot',
      session: { usedPercent: 42, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: start,
      error: null,
      status: 'ok'
    })
    await pending
    const done = await service.getState()
    expect(done.grok?.session?.usedPercent).toBe(66)
    expect(done.copilot?.session?.usedPercent).toBe(42)
    expect(done.muse?.status).toBe('unavailable')
  } finally {
    copilot.resolve({
      provider: 'copilot',
      session: null,
      weekly: null,
      updatedAt: start,
      error: null,
      status: 'unavailable'
    })
    service.stop()
  }
})
