import { afterEach, expect, it, vi } from 'vitest'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { clearClaudeUsageAdmissionForTests } from '../providers/claude/claude-usage-admission'
import { setClaudeUsageAdmissionRandomForTests } from '../providers/claude/claude-usage-holds'
import { RateLimitService } from './rate-limit-service'

const credentials = vi.hoisted(() => ({
  token: 'expired-token',
  expiresAt: Date.parse('2026-11-28T11:00:00Z')
}))

vi.mock('../providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    token: credentials.token,
    accessTokenExpiresAt: credentials.expiresAt,
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))
vi.mock('../providers/claude/claude-oauth-usage-request', () => ({
  fetchClaudeOAuthUsage: vi.fn()
}))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    accountUsagePreparation: (id: string) => ({
      configDir: `/accounts/${id}`,
      envPatch: { CLAUDE_CONFIG_DIR: `/accounts/${id}` },
      provenance: 'managed'
    })
  }),
  getClaudeWslProfileRouter: () => null
}))

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const start = Date.parse('2026-11-28T12:00:00Z')

afterEach(() => {
  clearClaudeUsageAdmissionForTests()
  vi.useRealTimers()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  credentials.token = 'expired-token'
  credentials.expiresAt = Date.parse('2026-11-28T11:00:00Z')
})

it('holds a rejected inactive token across opens, force, and hours until credentials rotate', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(
    new OAuthUsageError('OAuth API returned 401', 401, true)
  )
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  for (let pass = 0; pass < 3; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  const { inactiveClaudeAccounts } = await service.getState()
  expect(inactiveClaudeAccounts[0]?.rateLimits?.usageMetadata?.failureKind).toBe('stale-token')

  // Force and >1h elapsed do not re-send an unchanged 401 token.
  vi.setSystemTime(start + 180_000)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  vi.setSystemTime(start + 3_780_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  credentials.token = 'refreshed-token'
  vi.setSystemTime(start + 3_841_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[1]?.[0]).toBe('refreshed-token')
})

it('retries 5xx server errors while holding 403 missing-scope and unexpired 401 until token change', async () => {
  vi.useFakeTimers()
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(
    new OAuthUsageError('OAuth API returned 500', 500, false)
  )
  for (let pass = 0; pass < 2; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)

  for (const [error, expiresAt] of [
    [new OAuthUsageError('requires user:profile scope', 403, true), credentials.expiresAt] as const,
    [new OAuthUsageError('OAuth API returned 401', 401, true), start + 3_600_000] as const
  ]) {
    clearClaudeUsageAdmissionForTests()
    vi.mocked(fetchClaudeOAuthUsage).mockReset().mockRejectedValue(error)
    credentials.expiresAt = expiresAt
    const sub = new RateLimitService()
    sub.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
    for (let pass = 0; pass < 2; pass++) {
      vi.setSystemTime(start + (pass + 10) * 61_000)
      await sub.fetchInactiveClaudeAccountsOnOpen(false, pass === 1)
    }
    expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  }
})

it('honors 429 holds across force until retryAtMs expires and coalesces concurrent forced refreshes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  setClaudeUsageAdmissionRandomForTests(() => 0)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValueOnce(
    new OAuthUsageError('Claude usage is rate limited right now.', 429, true, 300_000)
  )
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Both non-forced and forced refreshes honor the active 429 hold.
  vi.setSystemTime(start + 61_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Once the 429 hold expires, a fresh read proceeds.
  vi.setSystemTime(start + 300_001)
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 40, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 300_001,
    error: null,
    status: 'ok'
  })
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(40)

  // Forced refresh arriving mid-non-forced pass shares the active flight and reuses its result within 10s.
  const nonForcedPass = Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
  vi.mocked(fetchClaudeOAuthUsage).mockImplementationOnce(() => nonForcedPass.promise)
  vi.setSystemTime(start + 362_000)
  const regular = service.fetchInactiveClaudeAccountsOnOpen(false, false)
  const forced1 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  const forced2 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  nonForcedPass.resolve({
    provider: 'claude',
    session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 362_500,
    error: null,
    status: 'ok'
  })
  await Promise.all([regular, forced1, forced2])
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(10)
})
