import { afterEach, expect, it, vi } from 'vitest'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { RateLimitService } from './rate-limit-service'

const credentials = vi.hoisted(() => ({
  token: 'idle-token',
  expiresAt: Date.parse('2026-11-28T16:00:00Z')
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
  vi.useRealTimers()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  credentials.token = 'idle-token'
  credentials.expiresAt = Date.parse('2026-11-28T16:00:00Z')
})

it('skips expired inactive credentials even on forced refresh and resumes on renewal', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  credentials.expiresAt = start
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
  await service.fetchInactiveClaudeAccountsOnOpen()
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).not.toHaveBeenCalled()
  const { inactiveClaudeAccounts } = await service.getState()
  expect(inactiveClaudeAccounts[0]?.rateLimits?.usageMetadata).toMatchObject({
    failureKind: 'stale-token',
    attemptedSources: []
  })

  credentials.expiresAt = start + 3_600_000
  vi.setSystemTime(start + 61_000)
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  })
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  expect((await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.status).toBe('ok')
})

it('holds a rejected inactive token past an hour until the token changes', async () => {
  vi.useFakeTimers()
  credentials.token = 'rejected-token'
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(
    new OAuthUsageError('OAuth API returned 401', 401, true)
  )
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
  for (const elapsed of [0, 61_000, 3_780_000]) {
    vi.setSystemTime(start + elapsed)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  credentials.token = 'refreshed-token'
  vi.setSystemTime(start + 3_841_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[1]?.[0]).toBe('refreshed-token')
})

it('recovers from a proxy 403 on manual refresh with the same token', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
  vi.mocked(fetchClaudeOAuthUsage)
    .mockRejectedValueOnce(new OAuthUsageError('Forbidden', 403, true))
    .mockResolvedValueOnce({
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: start,
      error: null,
      status: 'ok'
    })
  await service.fetchInactiveClaudeAccountsOnOpen()
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect((await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.status).toBe('ok')
})

it.each([
  ['a server error', new OAuthUsageError('OAuth API returned 500', 500, false)],
  ['a missing scope', new OAuthUsageError('requires user:profile scope', 403, true)]
])('keeps re-sending an inactive account token after %s', async (_label, error) => {
  vi.useFakeTimers()
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(error)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  for (let pass = 0; pass < 2; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
})

it('forces retry past retryAtMs holds and coalesces concurrent forced refreshes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValueOnce(
    new OAuthUsageError('Claude usage is rate limited right now.', 429, true, 300_000)
  )
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Non-forced open respects active Retry-After.
  vi.setSystemTime(start + 61_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Forced refresh bypasses active Retry-After directly.
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 40, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 61_500,
    error: null,
    status: 'ok'
  })
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(40)

  // Forced refresh arriving mid-non-forced pass queues a single forced pass and resolves per pass.
  const nonForcedPass = Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
  vi.mocked(fetchClaudeOAuthUsage)
    .mockImplementationOnce(() => nonForcedPass.promise)
    .mockResolvedValueOnce({
      provider: 'claude',
      session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: start + 123_000,
      error: null,
      status: 'ok'
    })
  vi.setSystemTime(start + 122_000)
  const regular = service.fetchInactiveClaudeAccountsOnOpen(false, false)
  const forced1 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  const forced2 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  nonForcedPass.resolve({
    provider: 'claude',
    session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 122_500,
    error: null,
    status: 'ok'
  })
  await Promise.all([regular, forced1, forced2])
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(25)
})
