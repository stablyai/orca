import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

// Guard the cancelled-roster scan from #53525.
it.each([100, 1000])(
  'stops cancelled inactive previews without rescanning a roster of %i',
  async (size) => {
    const service = new RateLimitService()
    let enabled = true
    service.setProviderUsagePolicyResolver(() => (enabled ? 'enabled' : 'disabled'))

    const claudeStarted = Promise.withResolvers<void>()
    const claudeReading = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchInactiveClaudeAccountUsage).mockImplementationOnce(() => {
      claudeStarted.resolve()
      return claudeReading.promise
    })
    const claudeAccounts = Array.from({ length: size }, (_, index) => ({ id: String(index) }))
    const claudeRoster = vi.fn(() => claudeAccounts)
    service.setInactiveClaudeAccountsResolver(claudeRoster)

    const codexStarted = Promise.withResolvers<void>()
    const codexHome = Promise.withResolvers<{ kind: 'ready'; managedHomePath: string }>()
    const resolveHome = () => {
      codexStarted.resolve()
      return codexHome.promise
    }
    const codexAccounts = claudeAccounts.map(({ id }) => ({ id, resolveHome }))
    const codexRoster = vi.fn(() => codexAccounts)
    service.setInactiveCodexAccountsResolver(codexRoster)

    const pending = Promise.all([
      service.fetchInactiveClaudeAccountsOnOpen(),
      service.fetchInactiveCodexAccountsOnOpen()
    ])
    await Promise.all([claudeStarted.promise, codexStarted.promise])
    enabled = false
    service.reconcileProviderUsage()
    claudeRoster.mockClear()
    codexRoster.mockClear()
    vi.mocked(fetchCodexRateLimits).mockClear()
    claudeReading.resolve({
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: 1,
      error: null,
      status: 'unavailable'
    })
    codexHome.resolve({ kind: 'ready', managedHomePath: '/unused' })
    await pending

    expect(claudeRoster).not.toHaveBeenCalled()
    expect(codexRoster).not.toHaveBeenCalled()
    expect(fetchCodexRateLimits).not.toHaveBeenCalled()
    expect(await service.getState()).toMatchObject({
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    })
  }
)

it.each([
  { cachedWeekly: null, liveWeekly: null, expectedWeekly: 40 },
  { cachedWeekly: 15, liveWeekly: null, expectedWeekly: 40 },
  { cachedWeekly: 15, liveWeekly: 65, expectedWeekly: 65 }
])(
  'merges overlapping inactive Claude readings with weekly $cachedWeekly → $liveWeekly',
  async ({ cachedWeekly, liveWeekly, expectedWeekly }) => {
    const service = new RateLimitService()
    const home = resolve('fixture-inactive-claude')
    const account = { accountId: 'team', runtime: 'host' as const, wslDistro: null }
    const now = Date.parse('2026-06-02T12:00:00Z')
    const resetsAt = now + 3_600_000
    const fetchedWindow = (usedPercent: number, windowMinutes: number) => ({
      usedPercent,
      windowMinutes,
      resetsAt,
      resetDescription: null
    })
    const liveWindow = (usedPercent: number) => ({
      used_percentage: usedPercent,
      resets_at: resetsAt / 1_000
    })
    const started = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<ProviderRateLimits>()
    service.setAccountUsageDeltasEnabled(() => true)
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'team' }])
    service.setLiveUsageAccountResolver(() => ({
      account,
      credentialRevision: 1,
      selectedOnHost: false
    }))
    vi.mocked(fetchInactiveClaudeAccountUsage).mockImplementationOnce(() => {
      started.resolve()
      return reading.promise
    })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const report = service.bindClaudeRateLimits(home, 'team')
      expect(report).toBeTypeOf('function')
      if (cachedWeekly !== null) {
        report?.({ configDir: home, fiveHour: null, sevenDay: liveWindow(cachedWeekly) })
      }
      clock.mockReturnValue(now + 1_000)
      const fetch = service.fetchInactiveClaudeAccountsOnOpen()
      await started.promise
      clock.mockReturnValue(now + 2_000)
      report?.({
        configDir: home,
        fiveHour: liveWindow(71),
        sevenDay: liveWeekly === null ? null : liveWindow(liveWeekly)
      })
      clock.mockReturnValue(now + 3_000)
      reading.resolve({
        provider: 'claude',
        session: fetchedWindow(20, 300),
        weekly: fetchedWindow(40, 10_080),
        fableWeekly: fetchedWindow(50, 10_080),
        planType: 'max',
        updatedAt: now + 3_000,
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'oauth',
          authProvenance: 'profile:team',
          readingAccount: account,
          attemptedAccount: account
        }
      })
      await fetch
      expect((await service.getState()).inactiveClaudeAccounts).toMatchObject([
        {
          accountId: 'team',
          isFetching: false,
          rateLimits: {
            session: { usedPercent: 71 },
            weekly: { usedPercent: expectedWeekly },
            fableWeekly: { usedPercent: 50 },
            planType: 'max',
            usageMetadata: { source: 'live-session', readingAccount: account }
          }
        }
      ])
    } finally {
      service.stop()
      clock.mockRestore()
    }
  }
)

it('skips future retryAtMs inactive Codex accounts even with force=true and resumes after expiry', async () => {
  const service = new RateLimitService()
  const now = Date.parse('2026-06-02T12:00:00Z')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  service.setProviderUsagePolicyResolver(() => 'enabled')
  service.setInactiveCodexAccountsResolver(() => [
    {
      id: 'codex-held',
      resolveHome: async () => ({
        kind: 'ready',
        managedHomePath: '/tmp/codex-held',
        backendUsageOnly: true
      })
    }
  ])
  vi.mocked(fetchCodexRateLimits).mockReset()
  vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce({
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: now,
    error: 'Rate limited',
    status: 'error',
    usageMetadata: { retryAtMs: now + 60_000 }
  })

  try {
    await service.fetchInactiveCodexAccountsOnOpen(true)
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)

    // Still inside Retry-After hold: forced refresh must admit zero reads.
    clock.mockReturnValue(now + 30_000)
    await service.fetchInactiveCodexAccountsOnOpen(true)
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)

    // Once Retry-After expires: forced refresh resumes.
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce({
      provider: 'codex',
      session: { usedPercent: 12, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: now + 61_000,
      error: null,
      status: 'ok'
    })
    clock.mockReturnValue(now + 61_000)
    await service.fetchInactiveCodexAccountsOnOpen(true)
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(2)
  } finally {
    service.stop()
    clock.mockRestore()
  }
})

it('queues one coalesced forced inactive Codex pass when manual refresh runs during an open pass', async () => {
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver(() => 'enabled')
  service.setInactiveCodexAccountsResolver(() => [
    {
      id: 'codex-1',
      resolveHome: async () => ({
        kind: 'ready',
        managedHomePath: '/tmp/codex-1',
        backendUsageOnly: true
      })
    }
  ])
  const firstStarted = Promise.withResolvers<void>()
  const firstReading = Promise.withResolvers<ProviderRateLimits>()
  const secondReading = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchCodexRateLimits)
    .mockReset()
    .mockImplementationOnce(() => {
      firstStarted.resolve()
      return firstReading.promise
    })
    .mockImplementationOnce(() => secondReading.promise)

  try {
    const openPass = service.fetchInactiveCodexAccountsOnOpen(false)
    await firstStarted.promise

    // Two concurrent manual refreshes during the open pass coalesce into a single forced follow-up.
    const manualA = service.fetchInactiveCodexAccountsOnOpen(true)
    const manualB = service.fetchInactiveCodexAccountsOnOpen(true)
    let manualASettled = false
    void manualA.then(() => {
      manualASettled = true
    })

    firstReading.resolve({
      provider: 'codex',
      session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: 100,
      error: null,
      status: 'ok'
    })
    await openPass
    await vi.waitFor(() => expect(fetchCodexRateLimits).toHaveBeenCalledTimes(2))
    expect(manualASettled).toBe(false)

    secondReading.resolve({
      provider: 'codex',
      session: { usedPercent: 55, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: 200,
      error: null,
      status: 'ok'
    })
    await Promise.all([manualA, manualB])
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(2)
    expect((await service.getState()).inactiveCodexAccounts).toMatchObject([
      { accountId: 'codex-1', rateLimits: { session: { usedPercent: 55 }, updatedAt: 200 } }
    ])
  } finally {
    service.stop()
  }
})
