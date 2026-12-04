import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { RateLimitService } from './rate-limit-service'

// #56777: concurrent quota cuts must share the same bounded backup reads.
it.each([100, 1_000])(
  'coalesces cut-triggered reads with %i accounts and honors a held backup',
  async (size) => {
    const service = new RateLimitService()
    service.setProviderUsagePolicyResolver(() => 'disabled')
    service.setAccountUsageDeltasEnabled(() => true)
    const snapshots = vi.fn()
    const legacyDeltas = vi.fn()
    service.onStateChange(snapshots)
    service.onUsageChange((_updates, legacy) => legacy.forEach((delta) => legacyDeltas(delta)))
    const now = Date.now()
    const slot = (accountId: string) => ({ accountId, runtime: 'host' as const, wslDistro: null })
    const ids = Array.from({ length: size }, (_, index) => `backup-${size - index - 1}`)
    const first = ids[0]
    const readStarted = Promise.withResolvers<void>()
    const finishFirst = Promise.withResolvers<void>()
    service.setCodexHomePathResolver(() => ({
      kind: 'ready',
      codexHomePath: resolve('active'),
      readingAccount: slot('active')
    }))
    service.setInactiveCodexAccountsResolver(() =>
      ids.toReversed().map((id) => ({
        id,
        readingAccount: slot(id),
        resolveHome: () => ({
          kind: 'ready',
          managedHomePath: resolve(id),
          backendUsageOnly: true
        })
      }))
    )
    const reads = vi.mocked(fetchCodexRateLimits)
    reads.mockReset().mockImplementation(async (options) => {
      const account = options?.readingAccount
      if (account?.accountId === first) {
        readStarted.resolve()
        await finishFirst.promise
        return {
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: now,
          error: 'rate limited',
          status: 'error',
          usageMetadata: { failureKind: 'rate-limited', retryAtMs: now + 60_000 }
        }
      }
      return {
        provider: 'codex',
        session: {
          usedPercent: 25,
          resetsAt: now + 120_000,
          windowMinutes: 300,
          resetDescription: null
        },
        weekly: null,
        updatedAt: now,
        error: null,
        status: 'ok',
        usageMetadata: { readingAccount: account }
      }
    })
    try {
      const current = () => true
      const read = service.refreshSwitchUsage('codex', ids, current)
      await readStarted.promise
      await Promise.all(ids.map(() => service.refreshSwitchUsage('codex', ids, current)))
      finishFirst.resolve()
      await read
      const count = (id: string) =>
        reads.mock.calls.filter(([options]) => options?.readingAccount?.accountId === id).length
      expect(count('active')).toBe(1)
      expect(count(first)).toBe(1)
      expect(count(ids[1])).toBe(1)
      expect(reads).toHaveBeenCalledTimes(3)
      expect(service.cachedAccountUsage('codex').size).toBe(0)
      expect(
        getObservedAccountUsage(service.cachedAccountUsage('codex', true), slot(ids[1]))?.status
      ).toBe('ok')
      await vi.waitFor(() =>
        expect(snapshots).toHaveBeenCalledWith(
          expect.objectContaining({
            rateLimits: expect.objectContaining({
              codex: expect.objectContaining({ status: 'ok' })
            })
          })
        )
      )
      snapshots.mockClear()
      await service.refreshSwitchUsage('codex', ids, current)
      await vi.waitFor(() =>
        expect(legacyDeltas).toHaveBeenCalledWith(expect.objectContaining({ accountId: ids[3] }))
      )
      expect(snapshots).not.toHaveBeenCalled()
      expect(count(first)).toBe(1)
      expect(count(ids[2]) + count(ids[3])).toBe(2)
    } finally {
      finishFirst.resolve()
      service.stop()
    }
  }
)

it('blocks automatic backup reads when the rate-limit service is stopped', async () => {
  const service = new RateLimitService()
  const reads = vi.mocked(fetchCodexRateLimits).mockClear()
  service.setInactiveCodexAccountsResolver(() => [
    {
      id: 'backup',
      readingAccount: { accountId: 'backup', runtime: 'host', wslDistro: null },
      resolveHome: () => ({
        kind: 'ready',
        managedHomePath: resolve('backup'),
        backendUsageOnly: true
      })
    }
  ])
  service.stop()
  await service.refreshSwitchUsage('codex', ['backup'], () => true)
  expect(reads).not.toHaveBeenCalled()
})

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

it.each([
  { cachedWeekly: null, liveWeekly: null, expectedWeekly: 40 },
  { cachedWeekly: 15, liveWeekly: null, expectedWeekly: 40 },
  { cachedWeekly: 15, liveWeekly: 65, expectedWeekly: 65 }
])(
  'merges overlapping inactive Codex readings by field with weekly $cachedWeekly → $liveWeekly',
  async ({ cachedWeekly, liveWeekly, expectedWeekly }) => {
    const service = new RateLimitService()
    const home = resolve('fixture-inactive-codex')
    const account = { accountId: 'backup', runtime: 'host' as const, wslDistro: null }
    const now = Date.parse('2026-06-02T12:00:00Z')
    const resetsAt = now + 3_600_000
    const fetchedWindow = (usedPercent: number, windowMinutes: number) => ({
      usedPercent,
      windowMinutes,
      resetsAt,
      resetDescription: null
    })
    const liveWindow = (usedPercent: number, windowDurationMins: number) => ({
      usedPercent,
      windowDurationMins,
      resetsAt: resetsAt / 1_000
    })
    const started = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<ProviderRateLimits>()
    service.setAccountUsageDeltasEnabled(() => true)
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setInactiveCodexAccountsResolver(() => [
      {
        id: 'backup',
        readingAccount: account,
        resolveHome: () => ({ kind: 'ready', managedHomePath: home, backendUsageOnly: true })
      }
    ])
    service.setLiveUsageAccountResolver(() => ({
      account,
      credentialRevision: 1,
      selectedOnHost: false
    }))
    vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
      started.resolve()
      return reading.promise
    })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const report = service.bindCodexRateLimits(home)
      expect(report).toBeTypeOf('function')
      if (cachedWeekly !== null) {
        report?.({
          payload: {
            rateLimits: {
              limitId: 'codex',
              secondary: liveWindow(cachedWeekly, 10_080)
            }
          },
          observedAt: now
        })
      }
      clock.mockReturnValue(now + 1_000)
      const fetch = service.fetchInactiveCodexAccountsOnOpen()
      await started.promise
      clock.mockReturnValue(now + 2_000)
      report?.({
        payload: {
          rateLimits: {
            limitId: 'codex',
            primary: liveWindow(71, 300),
            ...(liveWeekly === null ? {} : { secondary: liveWindow(liveWeekly, 10_080) })
          }
        },
        observedAt: now + 2_000
      })
      clock.mockReturnValue(now + 3_000)
      reading.resolve({
        provider: 'codex',
        session: fetchedWindow(20, 300),
        weekly: fetchedWindow(40, 10_080),
        planType: 'pro',
        rateLimitResetCredits: { availableCount: 2 },
        updatedAt: now + 3_000,
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'cli',
          readingAccount: account,
          attemptedAccount: account
        }
      })
      await fetch
      expect((await service.getState()).inactiveCodexAccounts).toMatchObject([
        {
          accountId: 'backup',
          isFetching: false,
          rateLimits: {
            session: { usedPercent: 71 },
            weekly: { usedPercent: expectedWeekly },
            planType: 'pro',
            rateLimitResetCredits: { availableCount: 2 },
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
