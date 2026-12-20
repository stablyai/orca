import { afterEach, expect, it, vi } from 'vitest'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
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
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  credentials.token = 'expired-token'
  credentials.expiresAt = Date.parse('2026-11-28T11:00:00Z')
})

it('does not re-send an inactive account token the usage server rejected', async () => {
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

  // An explicit forced refresh bypasses the per-read rejected-token hold and renews it on 401.
  vi.setSystemTime(start + 180_000)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[1]?.[0]).toBe('expired-token')

  // A wrongly stored expiry still gets one try an hour after the renewed rejection.
  vi.setSystemTime(start + 3_780_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)

  credentials.token = 'refreshed-token'
  vi.setSystemTime(start + 3_841_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[3]?.[0]).toBe('refreshed-token')
})

it.each([
  [
    'a server error',
    new OAuthUsageError('OAuth API returned 500', 500, false),
    credentials.expiresAt
  ],
  [
    'a missing scope',
    new OAuthUsageError('requires user:profile scope', 403, true),
    credentials.expiresAt
  ],
  [
    'a 401 before the stored expiry',
    new OAuthUsageError('OAuth API returned 401', 401, true),
    start + 3_600_000
  ]
])('keeps re-sending an inactive account token after %s', async (_label, error, expiresAt) => {
  vi.useFakeTimers()
  credentials.expiresAt = expiresAt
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

it('holds a rejected expired token across active Claude fetches until force or token rotation', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '')
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(
    new OAuthUsageError('OAuth API returned 401', 401, true)
  )
  class ActiveClaudeTestService extends RateLimitService {
    runActiveClaude(options?: { force?: boolean }) {
      return this.fetchClaudeOnly(options)
    }
  }
  const service = new ActiveClaudeTestService()
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir: '/accounts/active',
    envPatch: { CLAUDE_CONFIG_DIR: '/accounts/active' },
    provenance: 'managed'
  }))

  await service.runActiveClaude()
  await service.runActiveClaude()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  await service.runActiveClaude({ force: true })
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)

  credentials.token = 'fresh-token'
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 12, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 1_000,
    error: null,
    status: 'ok'
  })
  await service.runActiveClaude()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[2]?.[0]).toBe('fresh-token')

  // Recovery cleared the hold, so reverting to the previously rejected token polls once more.
  credentials.token = 'expired-token'
  await service.runActiveClaude()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
})
