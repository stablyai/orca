import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))

const providers = ['codex', 'antigravity'] as const
const NOW = Date.parse('2026-12-01T12:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

function createUsageFixture(provider: (typeof providers)[number]) {
  const settings = {
    disabledTuiAgents: [],
    claudeManagedAccounts: [],
    codexManagedAccounts: [],
    codexUsagePollingEnabled: true,
    antigravityUsagePollingEnabled: true
  }
  const key = provider === 'codex' ? 'codexUsagePollingEnabled' : 'antigravityUsagePollingEnabled'
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((id, context) =>
    resolveProviderUsagePolicy(id, settings, undefined, context)
  )
  const refresh =
    provider === 'codex'
      ? () => service.refreshCodexForTarget(undefined, true)
      : service.refreshAntigravity
  const fetch = vi.mocked(provider === 'codex' ? fetchCodexRateLimits : fetchAntigravityRateLimits)
  fetch.mockReset()
  const reading = {
    provider,
    status: 'ok',
    error: null,
    updatedAt: NOW,
    session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null
  } satisfies ProviderRateLimits
  const setPolling = (enabled: boolean) => {
    settings[key] = enabled
    service.reconcileProviderUsage({ triggerRefresh: false })
  }
  return { service, refresh, fetch, reading, setPolling }
}

it.each(providers)('honors the %s polling preference on explicit refresh', async (provider) => {
  const { service, refresh, fetch, reading, setPolling } = createUsageFixture(provider)
  fetch.mockResolvedValue(reading)
  try {
    setPolling(false)
    expect((await refresh())[provider]?.status).toBe('unavailable')
    expect(fetch).not.toHaveBeenCalled()
    setPolling(true)
    expect((await refresh())[provider]?.session?.usedPercent).toBe(25)
  } finally {
    service.stop()
  }
})

it.each(providers)(
  'discards late %s quota replies after polling is turned off',
  async (provider) => {
    const { service, refresh, fetch, reading, setPolling } = createUsageFixture(provider)
    const inFlight = Promise.withResolvers<AbortSignal | undefined>()
    const reply = Promise.withResolvers<ProviderRateLimits>()
    fetch.mockImplementationOnce((options?: { signal?: AbortSignal }) => {
      inFlight.resolve(options?.signal)
      return reply.promise
    })
    try {
      const pending = refresh()
      const signal = await inFlight.promise
      setPolling(false)
      expect(signal?.aborted).toBe(true)
      reply.resolve(reading)
      expect((await pending)[provider]).toMatchObject({ status: 'unavailable', session: null })
    } finally {
      reply.resolve(reading)
      service.stop()
    }
  }
)
