import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

it('preserves a newer live Claude receipt while fallback usage is pending', async () => {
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
    clock.mockReturnValue(now + 1_000)
    const fetch = service.readUsageLimitFallbackAccount('claude', 'team')
    await started.promise
    clock.mockReturnValue(now + 2_000)
    report?.({
      configDir: home,
      fiveHour: liveWindow(71),
      sevenDay: liveWindow(65)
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
    expect(await fetch).toMatchObject({ session: { usedPercent: 71 }, weekly: { usedPercent: 65 } })
    expect((await service.getState()).inactiveClaudeAccounts).toMatchObject([
      {
        accountId: 'team',
        isFetching: false,
        rateLimits: {
          session: { usedPercent: 71 },
          weekly: { usedPercent: 65 },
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
})
