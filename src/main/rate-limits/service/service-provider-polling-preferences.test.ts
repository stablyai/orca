import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS } from '../providers/antigravity/antigravity-usage-command'
import { antigravityUsageSignInHold } from '../providers/antigravity/antigravity-usage-credential-gate'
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
  const settings: Parameters<typeof resolveProviderUsagePolicy>[1] = {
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
  return { service, refresh, fetch, reading, setPolling, settings }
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

it('aborts an explicit Codex usage read only when polling is paused', () => {
  const { service, settings, setPolling } = createUsageFixture('codex')
  try {
    service.reconcileProviderUsage({ triggerRefresh: false })
    const signal = service.codexPollingAbortSignal()

    settings.disabledTuiAgents = ['codex']
    service.reconcileProviderUsage({ triggerRefresh: false })
    expect(signal.aborted).toBe(false)

    setPolling(false)
    expect(signal.aborted).toBe(true)
    setPolling(true)
    expect(service.codexPollingAbortSignal().aborted).toBe(false)
  } finally {
    service.stop()
  }
})

it('notifies subscribers when paused Codex usage clears the inactive cache', async () => {
  const { service, fetch, reading, setPolling } = createUsageFixture('codex')
  service.setInactiveCodexAccountsResolver(() => [
    { id: 'codex-2', resolveHome: () => ({ kind: 'ready', managedHomePath: '/codex-2' }) }
  ])
  fetch.mockResolvedValue(reading)
  try {
    await service.fetchInactiveCodexAccountsOnOpen(true)
    expect(
      (await service.getState()).inactiveCodexAccounts?.map(({ accountId }) => accountId)
    ).toEqual(['codex-2'])

    setPolling(false)
    const paused = Promise.withResolvers<void>()
    const unsubscribe = service.onStateChange(({ rateLimits }) => {
      if (rateLimits.codex?.status === 'unavailable') {
        paused.resolve()
      }
    })
    await paused.promise
    unsubscribe()

    const cleared = Promise.withResolvers<void>()
    service.onStateChange(({ rateLimits }) => {
      if (rateLimits.inactiveCodexAccounts?.length === 0) {
        cleared.resolve()
      }
    })
    service.discardPausedCodexUsage()
    await cleared.promise
  } finally {
    service.stop()
  }
})

it('restores the Antigravity sign-in hold without restoring quota windows', async () => {
  const { service, refresh, fetch, reading, setPolling } = createUsageFixture('antigravity')
  const hold = antigravityUsageSignInHold(ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS, NOW)
  fetch.mockResolvedValue({ ...hold, session: reading.session })
  try {
    expect((await refresh()).antigravity?.usageMetadata?.retryAtMs).toBe(
      ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS
    )

    setPolling(false)
    expect((await service.getState()).antigravity).toMatchObject({
      status: 'unavailable',
      session: null
    })
    setPolling(true)

    expect((await service.getState()).antigravity).toMatchObject(hold)
  } finally {
    service.stop()
  }
})
