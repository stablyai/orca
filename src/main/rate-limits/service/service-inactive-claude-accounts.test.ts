import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { clearClaudeUsageAdmissionForTests } from '../providers/claude/claude-usage-admission'
import { setClaudeUsageAdmissionRandomForTests } from '../providers/claude/claude-usage-holds'
import { INACTIVE_CLAUDE_PACING_MS } from './service-inactive-claude-fetch'
import { RateLimitService } from './rate-limit-service'

const testState = vi.hoisted(() => ({
  token: 'expired-token',
  tokensByDir: new Map<string, string>(),
  dirByAccountId: new Map<string, string>(),
  expiresAt: Date.parse('2026-11-28T11:00:00Z')
}))

vi.mock('../providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async (opts?: { configDir?: string }) => ({
    token: (opts?.configDir ? testState.tokensByDir.get(opts.configDir) : null) ?? testState.token,
    accessTokenExpiresAt: testState.expiresAt,
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: (auth?: { configDir?: string }) =>
    auth?.configDir ? { configDir: auth.configDir } : undefined
}))
vi.mock('../providers/claude/claude-oauth-usage-request', () => ({
  fetchClaudeOAuthUsage: vi.fn()
}))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    accountUsagePreparation: (id: string) => {
      const configDir = testState.dirByAccountId.get(id) ?? `/accounts/${id}`
      return { configDir, envPatch: { CLAUDE_CONFIG_DIR: configDir }, provenance: 'managed' }
    }
  }),
  getClaudeWslProfileRouter: () => null
}))

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const start = Date.parse('2026-11-28T12:00:00Z')
const okUsage = (usedPercent: number, updatedAt = Date.now()): ProviderRateLimits => ({
  provider: 'claude',
  session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt,
  error: null,
  status: 'ok'
})

afterEach(() => {
  clearClaudeUsageAdmissionForTests()
  vi.useRealTimers()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  testState.token = 'expired-token'
  testState.tokensByDir.clear()
  testState.dirByAccountId.clear()
  testState.expiresAt = Date.parse('2026-11-28T11:00:00Z')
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
  const firstState = await service.getState()
  expect(firstState.inactiveClaudeAccounts[0]?.rateLimits?.usageMetadata?.failureKind).toBe(
    'stale-token'
  )
  const firstUpdatedAt = firstState.inactiveClaudeAccounts[0]?.rateLimits?.updatedAt

  // Force and >1h elapsed do not re-send an unchanged 401 token or age its cached timestamp forward.
  vi.setSystemTime(start + 180_000)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  vi.setSystemTime(start + 3_780_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  expect((await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.updatedAt).toBe(
    firstUpdatedAt
  )

  testState.token = 'refreshed-token'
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
    [new OAuthUsageError('requires user:profile scope', 403, true), testState.expiresAt] as const,
    [new OAuthUsageError('OAuth API returned 401', 401, true), start + 3_600_000] as const
  ]) {
    clearClaudeUsageAdmissionForTests()
    vi.mocked(fetchClaudeOAuthUsage).mockReset().mockRejectedValue(error)
    testState.expiresAt = expiresAt
    const sub = new RateLimitService()
    sub.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
    for (let pass = 0; pass < 2; pass++) {
      vi.setSystemTime(start + (pass + 10) * 61_000)
      await sub.fetchInactiveClaudeAccountsOnOpen(false, pass === 1)
    }
    expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  }
})

it('honors 429 holds across force until retryAtMs expires and joins compatible passes regardless of force', async () => {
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

  // Both non-forced and forced refreshes honor the active 429 sweep hold.
  vi.setSystemTime(start + 61_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Once the 429 hold expires, a fresh read proceeds.
  vi.setSystemTime(start + 300_001)
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce(okUsage(40, start + 300_001))
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(40)

  // 60s debounce applies to forced passes too and is NOT reset by same-target refresh clicks.
  vi.setSystemTime(start + 315_000)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)

  // Forced and non-forced passes arriving mid-pass join without queueing a duplicate pass.
  const nonForcedPass = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchClaudeOAuthUsage).mockImplementationOnce(() => nonForcedPass.promise)
  vi.setSystemTime(start + 362_000)
  const regular = service.fetchInactiveClaudeAccountsOnOpen(false, false)
  const forced1 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  const forced2 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  nonForcedPass.resolve(okUsage(10, start + 362_500))
  await Promise.all([regular, forced1, forced2])
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(10)
})

it('paces only distinct real dispatches by 2s (0 sleep for aliases/cached/first/trailing) and never parks interactive work', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  testState.dirByAccountId.set('a1-alias', '/accounts/a1')
  testState.tokensByDir.set('/accounts/a1', 'tok-1')
  testState.tokensByDir.set('/accounts/a2', 'tok-2')
  testState.tokensByDir.set('/accounts/a3', 'tok-3')
  service.setInactiveClaudeAccountsResolver(() => [
    { id: 'a1' },
    { id: 'a1-alias' },
    { id: 'a2' },
    { id: 'a3' }
  ])
  const dispatchTimes: { token: string; at: number }[] = []
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (token) => {
    dispatchTimes.push({ token, at: Date.now() - start })
    return okUsage(token === 'tok-1' ? 11 : token === 'tok-2' ? 22 : 33)
  })

  const pass = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(0)
  // First account dispatches at +0ms; alias hits readsByHome with 0 sleep; a2 waits 2s.
  expect(dispatchTimes).toEqual([{ token: 'tok-1', at: 0 }])

  // Interactive read for a2 during the 2s gap dispatches immediately without waiting on inactive pacing.
  await vi.advanceTimersByTimeAsync(500)
  await fetchActiveClaudeRateLimits({
    authPreparation: {
      configDir: '/accounts/a2',
      envPatch: { CLAUDE_CONFIG_DIR: '/accounts/a2' },
      provenance: 'managed'
    },
    includeResetGrants: false,
    explicit: true
  })
  expect(dispatchTimes).toEqual([
    { token: 'tok-1', at: 0 },
    { token: 'tok-2', at: 500 }
  ])

  // At +2000ms a2 wakes, hits the 10s reuse cache (0 extra HTTP), and a3 dispatches immediately at +2000ms.
  await vi.advanceTimersByTimeAsync(INACTIVE_CLAUDE_PACING_MS - 500)
  await pass
  expect(dispatchTimes).toEqual([
    { token: 'tok-1', at: 0 },
    { token: 'tok-2', at: 500 },
    { token: 'tok-3', at: INACTIVE_CLAUDE_PACING_MS }
  ])
  expect((await service.getState()).inactiveClaudeAccounts.every((a) => !a.isFetching)).toBe(true)
})

it('stops on fresh denial at 3rd of 5 without stuck fetching rows, then skips cached 401 on later pass without starving healthy siblings', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  for (let i = 1; i <= 5; i++) {
    testState.tokensByDir.set(`/accounts/acc-${i}`, `tok-${i}`)
  }
  service.setInactiveClaudeAccountsResolver(() => [
    { id: 'acc-1' },
    { id: 'acc-2' },
    { id: 'acc-3' },
    { id: 'acc-4' },
    { id: 'acc-5' }
  ])
  const dispatched: string[] = []
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (token) => {
    dispatched.push(token)
    if (token === 'tok-3') {
      throw new OAuthUsageError('OAuth API returned 401', 401, true)
    }
    return okUsage(25)
  })

  const pass1 = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(10_000)
  await pass1
  expect(dispatched).toEqual(['tok-1', 'tok-2', 'tok-3'])
  const state1 = await service.getState()
  expect(state1.inactiveClaudeAccounts.some((a) => a.isFetching)).toBe(false)
  expect(
    state1.inactiveClaudeAccounts.find((a) => a.accountId === 'acc-3')?.rateLimits?.status
  ).toBe('error')

  // Later pass after 60s skips acc-3's cached 401 hold with 0 HTTP & 0 sleep and reaches acc-4 & acc-5.
  dispatched.length = 0
  vi.setSystemTime(start + 70_000)
  const pass2 = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(10_000)
  await pass2
  expect(dispatched).toEqual(['tok-1', 'tok-2', 'tok-4', 'tok-5'])
  const state2 = await service.getState()
  expect(
    state2.inactiveClaudeAccounts.find((a) => a.accountId === 'acc-5')?.rateLimits?.session
      ?.usedPercent
  ).toBe(25)
})

it('stops mid-pass on overlapping chat denial, respects active fresh vs cached 401, ignores stale active error in readsByHome, and scales O(1) at 50 accounts', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  testState.tokensByDir.set('/accounts/active', 'tok-active')
  testState.tokensByDir.set('/accounts/b1', 'tok-b1')
  testState.tokensByDir.set('/accounts/b2', 'tok-b2')
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir: '/accounts/active',
    envPatch: { CLAUDE_CONFIG_DIR: '/accounts/active' },
    provenance: 'managed'
  }))
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'b1' }, { id: 'b2' }])

  // 1) Active explicit fresh 401 stops immediate forced inactive sweep; cached 401 on retry does NOT starve siblings.
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (token) => {
    if (token === 'tok-active') {
      throw new OAuthUsageError('OAuth API returned 401', 401, true)
    }
    return okUsage(30)
  })
  await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Next combined refresh: active hits cached 401 (0 HTTP), so healthy siblings b1 & b2 proceed.
  await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
  const siblingPass = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  await vi.advanceTimersByTimeAsync(INACTIVE_CLAUDE_PACING_MS)
  await siblingPass
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)

  // 2) Active error is NOT seeded into readsByHome: alias on active home recovers once token rotates.
  testState.dirByAccountId.set('active-alias', '/accounts/active')
  testState.tokensByDir.set('/accounts/active', 'tok-active-rotated')
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'active-alias' }])
  vi.setSystemTime(start + 70_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(
    (await service.getState()).inactiveClaudeAccounts.find((a) => a.accountId === 'active-alias')
      ?.rateLimits?.session?.usedPercent
  ).toBe(30)

  // 3) Overlapping chat denial during the 2s gap stops pass before dispatching next sibling & preserves cache.
  clearClaudeUsageAdmissionForTests()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  testState.dirByAccountId.clear()
  testState.tokensByDir.set('/accounts/s1', 'tok-s1')
  testState.tokensByDir.set('/accounts/s2', 'tok-s2')
  testState.tokensByDir.set('/accounts/chat', 'tok-chat')
  service.setInactiveClaudeAccountsResolver(() => [{ id: 's1' }, { id: 's2' }])
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (token) => {
    if (token === 'tok-chat') {
      throw new OAuthUsageError('OAuth API returned 403', 403, true)
    }
    return okUsage(42)
  })
  vi.setSystemTime(start + 140_000)
  const overlapped = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(500)
  await fetchActiveClaudeRateLimits({
    authPreparation: {
      configDir: '/accounts/chat',
      envPatch: { CLAUDE_CONFIG_DIR: '/accounts/chat' },
      provenance: 'managed'
    },
    includeResetGrants: false,
    explicit: true
  })
  await vi.advanceTimersByTimeAsync(INACTIVE_CLAUDE_PACING_MS)
  await overlapped
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls.map(([t]) => t)).toEqual([
    'tok-s1',
    'tok-chat'
  ])
  expect((await service.getState()).inactiveClaudeAccounts.map((a) => a.accountId)).toEqual(['s1'])

  // 4) 50-account roster scans resolver O(1) times and aborts cleanly mid-gap without stuck fetching rows.
  clearClaudeUsageAdmissionForTests()
  vi.mocked(fetchClaudeOAuthUsage).mockReset().mockResolvedValue(okUsage(50))
  const roster = vi.fn(() =>
    Array.from({ length: 50 }, (_, i) => {
      testState.tokensByDir.set(`/accounts/r-${i}`, `tok-r-${i}`)
      return { id: `r-${i}` }
    })
  )
  service.setInactiveClaudeAccountsResolver(roster)
  vi.setSystemTime(start + 210_000)
  const abortedPass = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(500)
  service.stop()
  await abortedPass
  expect(roster).toHaveBeenCalledTimes(1)
  expect((await service.getState()).inactiveClaudeAccounts.some((a) => a.isFetching)).toBe(false)
})
