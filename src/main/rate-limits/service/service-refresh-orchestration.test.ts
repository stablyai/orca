import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitService } from './rate-limit-service'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import {
  consumeCodexRateLimitResetCredit,
  fetchCodexRateLimits
} from '../providers/codex/codex-fetcher'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { prepareOllamaResultPromise } from '../../ollama/ollama-usage-cycle-preparation'
import {
  deferred,
  errorProvider,
  flushMicrotasks,
  mockFreshBackgroundProviderFetches,
  okProvider,
  unavailableProvider,
  resetRateLimitProviderMocks
} from './rate-limit-service-test-harness'

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))

vi.mock('../providers/codex/codex-fetcher', () => ({
  consumeCodexRateLimitResetCredit: vi.fn(),
  fetchCodexRateLimits: vi.fn()
}))

vi.mock('../providers/gemini/gemini-usage-fetcher', () => ({
  fetchGeminiRateLimits: vi.fn()
}))

vi.mock('../providers/kimi/kimi-fetcher', () => ({
  fetchKimiRateLimits: vi.fn()
}))

vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: vi.fn()
}))

vi.mock('../providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: vi.fn()
}))

vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: vi.fn()
}))

vi.mock('../../ollama/ollama-usage-cycle-preparation', () => ({
  prepareOllamaResultPromise: vi.fn()
}))

vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))

vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: vi.fn()
}))

vi.mock('../providers/grok/grok-fetcher', () => ({
  fetchGrokRateLimits: vi.fn()
}))

vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: vi.fn()
}))

vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: vi.fn()
}))

vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: vi.fn(() => ({ status: 'missing' }))
}))

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: vi.fn(() => false)
}))

describe('RateLimitService', () => {
  beforeEach(() => {
    resetRateLimitProviderMocks()
    vi.mocked(prepareOllamaResultPromise).mockResolvedValue({
      status: 'fulfilled',
      value: unavailableProvider('ollama')
    })
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValue(okProvider('claude', 0, 1_000))
    vi.mocked(fetchCodexRateLimits).mockResolvedValue(okProvider('codex', 0, 1_000))
  })

  it('keeps modern Ollama usage after a transient failure', async () => {
    const service = new RateLimitService()
    const ollama: ProviderRateLimits = {
      provider: 'ollama',
      session: null,
      weekly: null,
      extraUsage: {
        unit: 'currency',
        balance: 4,
        currencyCode: 'USD',
        spent: 1,
        spendLimit: 5,
        spentPercent: 20,
        enabled: true,
        disabledReason: null,
        resetsAt: 4_000_000_060_000
      },
      ollamaUsageTotals: {
        spentUsd: 1,
        requestCount: 2,
        inputTokens: 300,
        cachedInputTokens: 100,
        outputTokens: 50,
        purchasedBalanceUsd: 0
      },
      updatedAt: 4_000_000_000_000,
      error: null,
      status: 'ok'
    }
    vi.mocked(prepareOllamaResultPromise)
      .mockResolvedValueOnce({ status: 'fulfilled', value: ollama })
      .mockResolvedValueOnce({
        status: 'fulfilled',
        value: errorProvider('ollama', 'temporary error')
      })

    await service.refresh()
    await service.refresh()

    expect(service.getState().ollama).toMatchObject({
      status: 'error',
      error: 'temporary error',
      extraUsage: { balance: 4 },
      ollamaUsageTotals: ollama.ollamaUsageTotals
    })
  })

  it('drains Ollama refreshes queued during a full refresh', async () => {
    const service = new RateLimitService()
    const firstOllamaCycle = deferred<Awaited<ReturnType<typeof prepareOllamaResultPromise>>>()
    const secondOllamaCycle = deferred<Awaited<ReturnType<typeof prepareOllamaResultPromise>>>()
    const firstCycleStarted = deferred<void>()
    const secondCycleStarted = deferred<void>()
    const result = { status: 'fulfilled' as const, value: unavailableProvider('ollama') }
    vi.mocked(prepareOllamaResultPromise)
      .mockImplementationOnce(() => {
        firstCycleStarted.resolve()
        return firstOllamaCycle.promise
      })
      .mockImplementationOnce(() => {
        secondCycleStarted.resolve()
        return secondOllamaCycle.promise
      })
      .mockResolvedValue(result)

    const fullRefresh = service.refresh()
    await firstCycleStarted.promise
    const ollamaRefreshDuringFullCycle = service.refreshOllama()
    firstOllamaCycle.resolve(result)

    await secondCycleStarted.promise
    const ollamaRefreshDuringQueuedCycle = service.refreshOllama()
    secondOllamaCycle.resolve(result)

    await Promise.all([fullRefresh, ollamaRefreshDuringFullCycle, ollamaRefreshDuringQueuedCycle])

    expect(prepareOllamaResultPromise).toHaveBeenCalledTimes(3)
  })

  it('runs a queued Codex refresh before a Grok-only drain becomes idle', async () => {
    const service = new RateLimitService()
    const grok = deferred<ProviderRateLimits>()
    vi.mocked(fetchGrokRateLimits).mockReturnValueOnce(grok.promise)
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(okProvider('codex', 42))

    const grokRefresh = service.refreshGrok()
    await flushMicrotasks(2)
    const codexRefresh = service.refreshForCodexAccountChange()

    grok.resolve(okProvider('grok', 70))
    await Promise.all([grokRefresh, codexRefresh])

    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
    expect(service.getState().codex?.session?.usedPercent).toBe(42)
  })

  it('drains an Ollama refresh queued during a Codex-only cycle, then the Codex refresh queued during that Ollama cycle', async () => {
    const service = new RateLimitService()
    const codex = deferred<ProviderRateLimits>()
    const queuedOllamaCycle = deferred<Awaited<ReturnType<typeof prepareOllamaResultPromise>>>()
    const queuedOllamaStarted = deferred<void>()
    vi.mocked(fetchCodexRateLimits)
      .mockReturnValueOnce(codex.promise)
      .mockResolvedValueOnce(okProvider('codex', 55))
    vi.mocked(prepareOllamaResultPromise).mockImplementationOnce(() => {
      queuedOllamaStarted.resolve()
      return queuedOllamaCycle.promise
    })

    const codexRefresh = service.refreshForCodexAccountChange()
    await flushMicrotasks(4)
    // A save queues Ollama while the Codex cycle runs.
    const ollamaRefresh = service.refreshOllama()

    codex.resolve(okProvider('codex', 43))
    await queuedOllamaStarted.promise
    // A forced switch arrives while the queued Ollama cycle runs; the drain must rerun Codex.
    const recodexRefresh = service.refreshForCodexAccountChange()
    // The queued Ollama cycle is still mid-read: its result applies after the requeued Codex cycle.
    void queuedOllamaCycle.resolve({
      status: 'fulfilled' as const,
      value: unavailableProvider('ollama')
    })
    await Promise.all([codexRefresh, ollamaRefresh, recodexRefresh])
    await flushMicrotasks(4)

    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(2)
    expect(prepareOllamaResultPromise).toHaveBeenCalledTimes(1)
    expect(service.getState().codex?.session?.usedPercent).toBe(55)
    expect(service.getState().ollama?.status).toBe('unavailable')
  })

  it('drains Ollama and Codex queued during a Claude-only cycle', async () => {
    const service = new RateLimitService()
    const claude = deferred<ProviderRateLimits>()
    const queuedOllamaCycle = deferred<Awaited<ReturnType<typeof prepareOllamaResultPromise>>>()
    const queuedOllamaStarted = deferred<void>()
    vi.mocked(fetchActiveClaudeRateLimits).mockReturnValueOnce(claude.promise)
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(okProvider('codex', 43))
    vi.mocked(prepareOllamaResultPromise).mockImplementationOnce(() => {
      queuedOllamaStarted.resolve()
      return queuedOllamaCycle.promise
    })

    const claudeRefresh = service.refreshClaudeForTarget()
    await flushMicrotasks(4)
    const ollamaRefresh = service.refreshOllama()
    const codexRefresh = service.refreshForCodexAccountChange()

    claude.resolve(okProvider('claude', 12))
    // Priority order: the queued Codex cycle must finish before the queued Ollama cycle starts,
    // so the start barrier below doubles as proof that Codex drained first.
    await queuedOllamaStarted.promise
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
    void queuedOllamaCycle.resolve({
      status: 'fulfilled' as const,
      value: unavailableProvider('ollama')
    })
    await Promise.all([claudeRefresh, ollamaRefresh, codexRefresh])

    expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
    expect(prepareOllamaResultPromise).toHaveBeenCalledTimes(1)
    expect(service.getState().claude?.session?.usedPercent).toBe(12)
    expect(service.getState().codex?.session?.usedPercent).toBe(43)
    expect(service.getState().ollama?.status).toBe('unavailable')
  })

  it('reads the account picked by a second switch made during a refresh', async () => {
    const service = new RateLimitService()
    const reads = [deferred<ProviderRateLimits>(), deferred<ProviderRateLimits>()]
    vi.mocked(fetchActiveClaudeRateLimits)
      .mockReturnValueOnce(reads[0].promise)
      .mockReturnValueOnce(reads[1].promise)
      .mockResolvedValueOnce(okProvider('claude', 55))
    void service.refresh()
    await flushMicrotasks(20)
    void service.refreshForClaudeAccountChange('acct-a')
    reads[0].resolve(okProvider('claude', 0))
    await flushMicrotasks(40)
    // The first switch's rerun is reading when the user switches again.
    void service.refreshForClaudeAccountChange('acct-b')
    reads[1].resolve(okProvider('claude', 11))
    await flushMicrotasks(60)
    expect(service.getState().claude?.session?.usedPercent).toBe(55)
  })

  it('keeps live Claude usage through refreshes without reading OAuth usage when disabled', async () => {
    mockFreshBackgroundProviderFetches()
    const service = new RateLimitService()
    service.setClaudeOAuthUsageEnabledResolver(() => false)
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'other' }])
    let home = '/claude/account-a'
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir: home,
      envPatch: { CLAUDE_CONFIG_DIR: home },
      provenance: home
    }))
    service.start({ fetchImmediately: false })
    await flushMicrotasks(20)
    service.stop()
    expect(service.getState().claude).toMatchObject({
      session: null,
      weekly: null,
      status: 'unavailable'
    })
    service.ingestLiveClaudeRateLimits({
      configDir: '/claude/account-a',
      fiveHour: { used_percentage: 33 },
      sevenDay: { used_percentage: 62 }
    })
    await service.refreshClaudeForTarget()
    await service.refresh()
    await service.fetchInactiveClaudeAccountsOnOpen()

    expect(service.getState().claude).toMatchObject({
      session: { usedPercent: 33 },
      weekly: { usedPercent: 62 },
      status: 'ok',
      usageMetadata: { source: 'live-session' }
    })
    expect(service.getState().inactiveClaudeAccounts).toEqual([])
    expect(service.usageReadingAccount('claude')).toEqual({
      home: '/claude/account-a',
      provenance: '/claude/account-a'
    })
    expect(service.requestUsageReading('claude')).toBe(false)
    expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
    expect(fetchInactiveClaudeAccountUsage).not.toHaveBeenCalled()

    home = '/claude/account-b'
    await service.refreshForClaudeAccountChange('outgoing')
    expect(service.getState().claude?.session).toBeNull()
    expect(service.getState().claude?.status).toBe('unavailable')
    service.ingestLiveClaudeRateLimits({
      configDir: '/claude/account-b',
      fiveHour: { used_percentage: 12 },
      sevenDay: null
    })
    expect(service.getState().claude?.session?.usedPercent).toBe(12)
    expect(service.usageReadingAccount('claude')).toEqual({
      home: '/claude/account-b',
      provenance: '/claude/account-b'
    })
  })

  it('cancels pending Claude usage and rejects its reply even after polling is enabled again', async () => {
    mockFreshBackgroundProviderFetches()
    const service = new RateLimitService()
    let enabled = true
    service.setClaudeOAuthUsageEnabledResolver(() => enabled)
    const started = deferred<AbortSignal | undefined>()
    const reply = deferred<ProviderRateLimits>()
    vi.mocked(fetchActiveClaudeRateLimits).mockImplementationOnce((options) => {
      started.resolve(options?.signal)
      return reply.promise
    })
    const refresh = service.refresh()
    const signal = await started.promise

    enabled = false
    service.discardClaudeOAuthUsage()
    expect(signal?.aborted).toBe(true)
    service.ingestLiveClaudeRateLimits({
      configDir: null,
      fiveHour: { used_percentage: 41 },
      sevenDay: null
    })
    enabled = true
    reply.resolve(okProvider('claude', 90))
    await refresh

    expect(service.getState().claude).toMatchObject({
      session: { usedPercent: 41 },
      status: 'ok',
      usageMetadata: { source: 'live-session' }
    })
  })

  it('retains only terminal-observed windows when disabling OAuth-enriched usage', async () => {
    mockFreshBackgroundProviderFetches()
    const service = new RateLimitService()
    let enabled = true
    service.setClaudeOAuthUsageEnabledResolver(() => enabled)
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({
      ...okProvider('claude', 20),
      weekly: { usedPercent: 50, windowMinutes: 10080, resetsAt: null, resetDescription: null },
      fableWeekly: {
        usedPercent: 70,
        windowMinutes: 10080,
        resetsAt: null,
        resetDescription: null
      },
      extraUsage: {
        unit: 'credits',
        enabled: true,
        balance: 100,
        unlimited: false,
        disabledReason: null,
        resetsAt: null
      }
    })
    await service.refresh()
    service.ingestLiveClaudeRateLimits({
      configDir: null,
      fiveHour: { used_percentage: 35 },
      sevenDay: null
    })
    expect(service.getState().claude?.weekly?.usedPercent).toBe(50)

    enabled = false
    service.discardClaudeOAuthUsage()
    await service.refresh()

    expect(service.getState().claude).toMatchObject({
      session: { usedPercent: 35 },
      weekly: null,
      usageMetadata: { source: 'live-session' }
    })
    expect(service.getState().claude?.fableWeekly).toBeFalsy()
    expect(service.getState().claude?.extraUsage).toBeFalsy()
    await service.refreshForClaudeAccountChange('outgoing')
    expect(service.getState().claude?.session).toBeNull()
  })

  it('discards pending inactive-account usage when polling is disabled', async () => {
    const service = new RateLimitService()
    let enabled = true
    service.setClaudeOAuthUsageEnabledResolver(() => enabled)
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'other' }, { id: 'another' }])
    const started = deferred<AbortSignal | undefined>()
    const reply = deferred<ProviderRateLimits>()
    vi.mocked(fetchInactiveClaudeAccountUsage).mockImplementationOnce((_account, options) => {
      started.resolve(options?.signal)
      return reply.promise
    })
    const refresh = service.fetchInactiveClaudeAccountsOnOpen()
    const signal = await started.promise

    enabled = false
    service.discardClaudeOAuthUsage()
    expect(signal?.aborted).toBe(true)
    enabled = true
    reply.resolve(okProvider('claude', 90))
    await refresh

    expect(service.getState().inactiveClaudeAccounts).toEqual([])
    expect(service.getState().claude).toMatchObject({
      session: null,
      weekly: null,
      status: 'unavailable'
    })
  })

  it.each(['all', 'claude'] as const)(
    'does not revive a canceled %s request still preparing account attribution',
    async (cycle) => {
      mockFreshBackgroundProviderFetches()
      const service = new RateLimitService()
      let enabled = true
      service.setClaudeOAuthUsageEnabledResolver(() => enabled)
      const oldAuth = { configDir: '/claude/old', envPatch: {}, provenance: 'old' }
      const preparation = deferred<typeof oldAuth>()
      service.setClaudeAuthPreparationResolver(
        vi
          .fn()
          .mockReturnValueOnce(preparation.promise)
          .mockResolvedValue({
            configDir: '/claude/current',
            envPatch: { CLAUDE_CONFIG_DIR: '/claude/current' },
            provenance: 'current'
          })
      )
      const refresh = cycle === 'all' ? service.refresh() : service.refreshClaudeForTarget()
      enabled = false
      service.discardClaudeOAuthUsage()
      enabled = true
      preparation.resolve(oldAuth)
      await refresh

      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalledWith(
        expect.objectContaining({ authPreparation: oldAuth })
      )
      service.ingestLiveClaudeRateLimits({
        configDir: '/claude/current',
        fiveHour: { used_percentage: 15 },
        sevenDay: null
      })
      expect(service.getState().claude?.session?.usedPercent).toBe(15)
      expect(service.usageReadingAccount('claude')).toEqual({
        home: '/claude/current',
        provenance: 'current'
      })
    }
  )
  it('keeps the read plan and its account on live posts only from that same login', async () => {
    mockFreshBackgroundProviderFetches()
    const service = new RateLimitService()
    let provenance = 'profile:a'
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir: '/claude/a',
      envPatch: { CLAUDE_CONFIG_DIR: '/claude/a' },
      provenance
    }))
    const readingAccount = { accountId: 'a', runtime: 'host', wslDistro: null } as const
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({
      ...okProvider('claude', 10),
      planType: 'max_20x',
      usageMetadata: { authProvenance: 'profile:a', readingAccount }
    })
    await service.refresh()
    service.ingestLiveClaudeRateLimits({
      configDir: '/claude/a',
      fiveHour: { used_percentage: 30 },
      sevenDay: null
    })
    expect(service.getState().claude).toMatchObject({
      session: { usedPercent: 30 },
      planType: 'max_20x',
      usageMetadata: { source: 'live-session', readingAccount }
    })

    // The same folder now holds another login: its posts must not inherit a's plan.
    provenance = 'system'
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce(okProvider('claude', 5))
    await service.refreshClaudeForTarget()
    service.ingestLiveClaudeRateLimits({
      configDir: '/claude/a',
      fiveHour: { used_percentage: 40 },
      sevenDay: null
    })
    expect(service.getState().claude?.session?.usedPercent).toBe(40)
    expect(service.getState().claude?.planType).toBeUndefined()
    expect(service.getState().claude?.usageMetadata?.readingAccount).toBeUndefined()
  })
  it('keeps the account on the usage read right after redeeming a Codex reset', async () => {
    mockFreshBackgroundProviderFetches()
    const service = new RateLimitService()
    const readingAccount = { accountId: 'a', runtime: 'host', wslDistro: null } as const
    service.setCodexHomePathResolver(() => ({
      kind: 'ready',
      codexHomePath: '/codex/a',
      readingAccount
    }))
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(okProvider('codex', 50))
    await service.refresh()
    vi.mocked(consumeCodexRateLimitResetCredit).mockResolvedValueOnce('reset')
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce({
      ...okProvider('codex', 0),
      planType: 'pro'
    })
    const { state } = await service.consumeCodexRateLimitResetCredit({
      idempotencyKey: 'key',
      target: { runtime: 'host', wslDistro: null },
      codexHomePath: '/codex/a'
    })
    // The reply replaces the renderer's state, so it must name the account as the push does.
    for (const codex of [service.getState().codex, state.codex]) {
      expect(codex).toMatchObject({ planType: 'pro', usageMetadata: { readingAccount } })
    }
  })
})
