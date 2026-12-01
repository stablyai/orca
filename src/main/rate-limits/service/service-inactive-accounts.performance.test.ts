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
