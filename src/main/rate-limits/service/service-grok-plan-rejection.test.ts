import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { RateLimitService } from './rate-limit-service'
import { MIN_REFETCH_MS, STALE_THRESHOLD_MS } from './service-types'

const { okReading } = vi.hoisted(() => ({
  okReading: (provider: ProviderRateLimits['provider'], usedPercent = 25): ProviderRateLimits => ({
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  })
}))

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: async () => okReading('claude', 11)
}))
vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: async () => okReading('antigravity', 15)
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async () => okReading('claude', 12)
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: async () => okReading('codex', 22)
}))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: async () => okReading('opencode-go', 33)
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({
  fetchKimiRateLimits: async () => okReading('kimi', 44)
}))
vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: async () => okReading('minimax', 55)
}))
vi.mock('../providers/grok/grok-fetcher', () => ({
  fetchGrokRateLimits: vi.fn()
}))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' as const })
}))
vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: async () => okReading('cursor', 77)
}))
vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: async () => ({ status: 'missing' as const })
}))
vi.mock('../providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: async () => okReading('zcode', 88)
}))
vi.mock('../providers/mistral-vibe/mistral-vibe-usage-fetcher', () => ({
  fetchMistralVibeRateLimits: async () => okReading('mistral-vibe', 99)
}))
vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: async () => okReading('muse', 99)
}))
vi.mock('../providers/copilot/copilot-fetcher', () => ({
  fetchCopilotRateLimits: async () => ({
    configured: false,
    rateLimits: okReading('copilot', 10)
  })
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

const START_MS = Date.parse('2026-11-30T12:00:00Z')

const grokSlot = (accountId: string) => ({ accountId, runtime: 'host' as const, wslDistro: null })

const grokPlanRejection = (accountId?: string): ProviderRateLimits => ({
  provider: 'grok',
  session: null,
  weekly: null,
  updatedAt: Date.now(),
  error: 'Grok usage is not available yet for Grok Build 2.0 sign-ins',
  status: 'unavailable',
  usageMetadata: {
    unsupportedUsage: true,
    source: 'cli',
    failureKind: 'usage-unavailable',
    ...(accountId ? { attemptedAccount: grokSlot(accountId) } : {})
  }
})

const grokCliWeeklyOk = (usedPercent: number, accountId?: string): ProviderRateLimits => ({
  provider: 'grok',
  session: null,
  weekly: {
    usedPercent,
    windowMinutes: 10_080,
    resetsAt: START_MS + 86_400_000,
    resetDescription: 'Tomorrow'
  },
  updatedAt: Date.now(),
  error: null,
  status: 'ok',
  usageMetadata: {
    source: 'cli',
    authProvenance: `${accountId ?? 'Grok account'} (Premium)`,
    ...(accountId ? { attemptedAccount: grokSlot(accountId) } : {})
  }
})

function wireGrokPolicy(service: RateLimitService) {
  service.setProviderUsagePolicyResolver((provider, context) =>
    resolveProviderUsagePolicy(
      provider,
      { disabledTuiAgents: [], claudeManagedAccounts: [], codexManagedAccounts: [] },
      { statusBarVisible: true, statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS, 'grok'] },
      context
    )
  )
}

describe('RateLimitService Grok CLI plan rejection', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START_MS)
    vi.mocked(fetchGrokRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('grok', 66))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('retains recent unreset Grok quota only for the same account on CLI plan rejection across full polling and Grok-only refresh (#73964)', async () => {
    const service = new RateLimitService()
    wireGrokPolicy(service)
    const unavailable = { status: 'unavailable', weekly: null }
    vi.mocked(fetchGrokRateLimits).mockImplementation(async () => grokPlanRejection('alice@x.test'))

    // Without a prior reading, both full polling and Grok-only refresh surface unavailable.
    expect((await service.refresh()).grok).toMatchObject(unavailable)
    expect((await service.refreshGrok()).grok).toMatchObject(unavailable)

    // Same account retains recent unreset quota across full polling and Grok-only refresh.
    vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(grokCliWeeklyOk(34, 'alice@x.test'))
    expect((await service.refreshGrok()).grok?.weekly?.usedPercent).toBe(34)

    vi.setSystemTime(START_MS + MIN_REFETCH_MS)
    expect((await service.refresh()).grok).toMatchObject({
      status: 'error',
      weekly: { usedPercent: 34 },
      usageMetadata: {
        unsupportedUsage: true,
        source: 'cli',
        failureKind: 'usage-unavailable',
        lastSuccessfulSource: 'cli',
        attemptedAccount: grokSlot('alice@x.test')
      }
    })
    vi.setSystemTime(START_MS + 2 * MIN_REFETCH_MS)
    expect((await service.refreshGrok()).grok).toMatchObject({
      status: 'error',
      weekly: { usedPercent: 34 },
      usageMetadata: { attemptedAccount: grokSlot('alice@x.test') }
    })

    // Account switch A -> B must not retain A's quota on full polling or Grok-only refresh.
    vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(grokPlanRejection('bob@x.test'))
    expect((await service.refresh()).grok).toMatchObject({
      ...unavailable,
      usageMetadata: { attemptedAccount: grokSlot('bob@x.test') }
    })
    vi.mocked(fetchGrokRateLimits)
      .mockResolvedValueOnce(grokCliWeeklyOk(34, 'alice@x.test'))
      .mockResolvedValueOnce(grokPlanRejection('bob@x.test'))
    expect((await service.refreshGrok()).grok?.weekly?.usedPercent).toBe(34)
    expect((await service.refreshGrok()).grok).toMatchObject({
      ...unavailable,
      usageMetadata: { attemptedAccount: grokSlot('bob@x.test') }
    })

    // Identity-less plan rejection must not retain an identity-bearing previous reading.
    for (const prior of [grokCliWeeklyOk(34, 'alice@x.test'), grokCliWeeklyOk(34)]) {
      vi.mocked(fetchGrokRateLimits)
        .mockResolvedValueOnce(prior)
        .mockResolvedValueOnce(grokPlanRejection())
      expect((await service.refreshGrok()).grok?.weekly?.usedPercent).toBe(34)
      expect((await service.refreshGrok()).grok).toMatchObject(unavailable)
    }

    // Once the cached reading ages past STALE_THRESHOLD_MS, same-account plan rejection surfaces unavailable.
    vi.setSystemTime(START_MS + 3 * MIN_REFETCH_MS)
    vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(grokCliWeeklyOk(34, 'alice@x.test'))
    expect((await service.refreshGrok()).grok?.weekly?.usedPercent).toBe(34)
    vi.setSystemTime(START_MS + 3 * MIN_REFETCH_MS + STALE_THRESHOLD_MS + 1_000)
    expect((await service.refreshGrok()).grok).toMatchObject(unavailable)
  })

  it('clears cached Grok quota on genuine unavailability across full polling and Grok-only refresh (#73964)', async () => {
    const service = new RateLimitService()
    wireGrokPolicy(service)
    const unavail = (error: string, usageMetadata?: ProviderRateLimits['usageMetadata']) => ({
      provider: 'grok' as const,
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error,
      status: 'unavailable' as const,
      ...(usageMetadata ? { usageMetadata } : {})
    })

    vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(grokCliWeeklyOk(34, 'alice@x.test'))
    expect((await service.refreshGrok()).grok?.weekly?.usedPercent).toBe(34)
    vi.setSystemTime(START_MS + MIN_REFETCH_MS)
    vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(
      unavail('Grok usage is not available yet for Grok Build 2.0 sign-ins', {
        unsupportedUsage: true
      })
    )
    expect((await service.refresh()).grok).toMatchObject({
      status: 'unavailable',
      weekly: null,
      usageMetadata: { unsupportedUsage: true }
    })

    vi.mocked(fetchGrokRateLimits)
      .mockResolvedValueOnce(grokCliWeeklyOk(41, 'alice@x.test'))
      .mockResolvedValueOnce(unavail('Not signed in to Grok — run grok login'))
    expect((await service.refreshGrok()).grok?.weekly?.usedPercent).toBe(41)
    expect((await service.refreshGrok()).grok).toMatchObject({
      status: 'unavailable',
      weekly: null,
      error: 'Not signed in to Grok — run grok login'
    })
  })
})
