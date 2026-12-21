import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { clearClaudeUsageAdmissionForTests } from '../providers/claude/claude-usage-admission'
import {
  recordClaudeHttpDenialSync,
  setClaudeUsageAdmissionRandomForTests
} from '../providers/claude/claude-usage-holds'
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
const authOf = (dir: string) => ({
  configDir: dir,
  envPatch: { CLAUDE_CONFIG_DIR: dir },
  provenance: 'managed' as const
})
const rosterOf = (ids: readonly string[]) => ids.map((id) => ({ id }))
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
  for (const i of [1, 2, 3]) {
    testState.tokensByDir.set(`/accounts/a${i}`, `tok-${i}`)
  }
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['a1', 'a1-alias', 'a2', 'a3']))
  const dispatchTimes: { token: string; at: number }[] = []
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (token) => {
    dispatchTimes.push({ token, at: Date.now() - start })
    return okUsage(token === 'tok-1' ? 11 : token === 'tok-2' ? 22 : 33)
  })
  const pass = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(0)
  expect(dispatchTimes).toEqual([{ token: 'tok-1', at: 0 }])

  // Interactive read for a2 during the 2s gap dispatches immediately without waiting on inactive pacing.
  await vi.advanceTimersByTimeAsync(500)
  await fetchActiveClaudeRateLimits({
    authPreparation: authOf('/accounts/a2'),
    includeResetGrants: false,
    explicit: true
  })
  expect(dispatchTimes).toEqual([
    { token: 'tok-1', at: 0 },
    { token: 'tok-2', at: 500 }
  ])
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
  service.setInactiveClaudeAccountsResolver(() =>
    rosterOf(['acc-1', 'acc-2', 'acc-3', 'acc-4', 'acc-5'])
  )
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
  const s1 = (await service.getState()).inactiveClaudeAccounts
  expect(s1.some((a) => a.isFetching)).toBe(false)
  expect(s1.find((a) => a.accountId === 'acc-3')?.rateLimits?.status).toBe('error')

  dispatched.length = 0
  vi.setSystemTime(start + 70_000)
  const pass2 = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(10_000)
  await pass2
  expect(dispatched).toEqual(['tok-1', 'tok-2', 'tok-4', 'tok-5'])
  expect(
    (await service.getState()).inactiveClaudeAccounts.find((a) => a.accountId === 'acc-5')
      ?.rateLimits?.session?.usedPercent
  ).toBe(25)
})

it('stops mid-pass on overlapping chat denial, respects active fresh vs cached 401, ignores stale active error in readsByHome, and scales O(1) at 50 accounts', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  for (const id of ['active', 'b1', 'b2', 's1', 's2', 'chat']) {
    testState.tokensByDir.set(`/accounts/${id}`, `tok-${id}`)
  }
  service.setClaudeAuthPreparationResolver(async () => authOf('/accounts/active'))
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['b1', 'b2']))

  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (t) => {
    if (t === 'tok-active') {
      throw new OAuthUsageError('OAuth API returned 401', 401, true)
    }
    return okUsage(30)
  })
  await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
  const siblingPass = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  await vi.advanceTimersByTimeAsync(INACTIVE_CLAUDE_PACING_MS)
  await siblingPass
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)

  testState.dirByAccountId.set('active-alias', '/accounts/active')
  testState.tokensByDir.set('/accounts/active', 'tok-active-rotated')
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['active-alias']))
  vi.setSystemTime(start + 70_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(
    (await service.getState()).inactiveClaudeAccounts.find((a) => a.accountId === 'active-alias')
      ?.rateLimits?.session?.usedPercent
  ).toBe(30)

  clearClaudeUsageAdmissionForTests()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  testState.dirByAccountId.clear()
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['s1', 's2']))
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (t) => {
    if (t === 'tok-chat') {
      throw new OAuthUsageError('OAuth API returned 403', 403, true)
    }
    return okUsage(42)
  })
  vi.setSystemTime(start + 140_000)
  const overlapped = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(500)
  await fetchActiveClaudeRateLimits({
    authPreparation: authOf('/accounts/chat'),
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

it('publishes <= 101 frames on a 100-row warm sweep and 0 frames on all-cached-401 passes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  const accounts = Array.from({ length: 100 }, (_, i) => {
    testState.tokensByDir.set(`/accounts/w-${i}`, `tok-w-${i}`)
    return { id: `w-${i}` }
  })
  service.setInactiveClaudeAccountsResolver(() => accounts)
  let pct = 10
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async () => okUsage(pct))
  const warmPass = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(100 * INACTIVE_CLAUDE_PACING_MS)
  await warmPass

  let frames = 0
  const unsub = service.onStateChange(() => void (frames += 1))
  pct = 20
  vi.setSystemTime(Date.now() + 61_000)
  const secondPass = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(100 * INACTIVE_CLAUDE_PACING_MS)
  await secondPass
  await vi.advanceTimersByTimeAsync(0)
  unsub()
  expect(frames).toBeLessThanOrEqual(101)
  expect((await service.getState()).inactiveClaudeAccounts.every((a) => !a.isFetching)).toBe(true)

  clearClaudeUsageAdmissionForTests()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  const [heldService, heldIds] = [new RateLimitService(), ['h0', 'h1', 'h2']]
  for (const id of heldIds) {
    testState.tokensByDir.set(`/accounts/${id}`, `tok-${id}`)
    vi.mocked(fetchClaudeOAuthUsage).mockRejectedValueOnce(new OAuthUsageError('401', 401, true))
    await fetchActiveClaudeRateLimits({
      authPreparation: authOf(`/accounts/${id}`),
      includeResetGrants: false
    })
  }
  heldService.setInactiveClaudeAccountsResolver(() => heldIds.map((id) => ({ id })))
  await heldService.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(0)
  let heldFrames = 0
  const unsubHeld = heldService.onStateChange(() => void (heldFrames += 1))
  vi.mocked(fetchClaudeOAuthUsage).mockClear()
  vi.setSystemTime(Date.now() + 61_000)
  await heldService.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(0)
  unsubHeld()
  expect(fetchClaudeOAuthUsage).not.toHaveBeenCalled()
  expect(heldFrames).toBe(0)
})

it('cancels before send on mid-prep host denial and skips sleep on pre-dispatch errors', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  for (const id of ['p1', 'p2']) {
    testState.tokensByDir.set(`/accounts/${id}`, `tok-${id}`)
  }
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['p1', 'p2']))
  let sends = 0
  vi.mocked(fetchClaudeOAuthUsage).mockImplementationOnce(async (_t, _s, _a, hooks) => {
    await Promise.resolve()
    recordClaudeHttpDenialSync('host:/accounts/other', 'other-dig', 'base', 403)
    hooks?.onBeforeDispatch?.()
    return ((sends += 1), okUsage(10))
  })
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(sends).toBe(0)
  expect((await service.getState()).inactiveClaudeAccounts).toEqual([])

  clearClaudeUsageAdmissionForTests()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  const times: number[] = []
  const t0 = start + 120_000
  vi.setSystemTime(t0)
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['p1', 'p2']))
  vi.mocked(fetchClaudeOAuthUsage)
    .mockImplementationOnce(async () => {
      times.push(Date.now() - t0)
      throw new Error('proxy backoff')
    })
    .mockImplementationOnce(async (_t, _s, _a, hooks) => {
      hooks?.onBeforeDispatch?.()
      times.push(Date.now() - t0)
      return okUsage(55)
    })
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(times).toEqual([0, 0])
})

it('preserves active denial across overlaps/chat, scopes 429s, blocks denied queued drains, preserves alias timestamps, and resets debounce on resolver change', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  for (const id of [
    'active',
    'b1',
    'chat',
    'chat-rl',
    'q1',
    'q2',
    'q3',
    'denied',
    'dup',
    'fresh-new'
  ]) {
    testState.tokensByDir.set(`/accounts/${id}`, `tok-${id}`)
  }
  service.setClaudeAuthPreparationResolver(async () => authOf('/accounts/active'))
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['b1']))
  const sent: string[] = []
  const [activeStarted, activeGate] = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<ProviderRateLimits>()
  ]
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (token) => {
    sent.push(token)
    return token === 'tok-active' ? (activeStarted.resolve(), activeGate.promise) : okUsage(35)
  })
  const readActive = (dir: string, explicit: boolean) =>
    fetchActiveClaudeRateLimits({
      authPreparation: authOf(dir),
      includeResetGrants: false,
      explicit
    })

  // 1) Overlapping explicit refreshes hitting active 401 -> 0 backup GETs even after unrelated chat 200.
  const host = { runtime: 'host' as const, wslDistro: null }
  const [r1, r2] = [
    service.refreshClaudeForTarget(host, true),
    service.refreshClaudeForTarget(host, true)
  ]
  await activeStarted.promise
  activeGate.reject(new OAuthUsageError('OAuth API returned 401', 401, true))
  await Promise.all([r1, r2])
  await readActive('/accounts/chat', true)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(sent).toEqual(['tok-active', 'tok-chat'])
  await service.refreshClaudeForTarget(host, true)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(sent).toEqual(['tok-active', 'tok-chat', 'tok-b1'])

  // 2) Unrelated chat custom-home 429 does NOT block a subsequent sweep of unrelated healthy homes.
  sent.length = 0
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (t) => {
    sent.push(t)
    if (t === 'tok-chat-rl') {
      throw new OAuthUsageError('rate limited', 429, true, 300_000)
    }
    return okUsage(44)
  })
  await readActive('/accounts/chat-rl', true)
  vi.setSystemTime(start + 70_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(sent).toEqual(['tok-chat-rl', 'tok-b1'])

  // 3) Denial during 2s gap + generation eviction + queued force does NOT escape denial.
  clearClaudeUsageAdmissionForTests()
  sent.length = 0
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['q1', 'q2', 'q3']))
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (t) => {
    sent.push(t)
    if (t === 'tok-denied') {
      throw new OAuthUsageError('401', 401, true)
    }
    return okUsage(60)
  })
  vi.setSystemTime(start + 140_000)
  const p = service.fetchInactiveClaudeAccountsOnOpen()
  await vi.advanceTimersByTimeAsync(500)
  await readActive('/accounts/denied', false)
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['q1', 'q2']))
  service.evictInactiveClaudeCache('q3')
  const queuedForce = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  await vi.advanceTimersByTimeAsync(INACTIVE_CLAUDE_PACING_MS * 2)
  await Promise.all([p, queuedForce])
  expect(sent).toEqual(['tok-q1', 'tok-denied'])

  // 4) Alias sharing a 401 home preserves its observation timestamp across +61s and +122s reopens.
  clearClaudeUsageAdmissionForTests()
  sent.length = 0
  testState.dirByAccountId.set('dup-alias', '/accounts/dup')
  vi.mocked(fetchClaudeOAuthUsage).mockImplementation(async (t) => {
    sent.push(t)
    throw new OAuthUsageError('401', 401, true)
  })
  const tBase = start + 210_000
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['dup', 'dup-alias']))
  vi.setSystemTime(tBase)
  await service.fetchInactiveClaudeAccountsOnOpen()
  vi.setSystemTime(tBase + 61_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  const aliasAt61 = (await service.getState()).inactiveClaudeAccounts.find(
    (a) => a.accountId === 'dup-alias'
  )?.rateLimits?.updatedAt
  vi.setSystemTime(tBase + 122_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  const at122 = (await service.getState()).inactiveClaudeAccounts
  expect(sent).toEqual(['tok-dup'])
  expect(at122.find((a) => a.accountId === 'dup')?.rateLimits?.updatedAt).toBe(tBase)
  expect(at122.find((a) => a.accountId === 'dup-alias')?.rateLimits?.updatedAt).toBe(aliasAt61)

  // 5) Replacing resolver resets debounce for the new generation immediately.
  testState.dirByAccountId.clear()
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValue(okUsage(77))
  service.setInactiveClaudeAccountsResolver(() => rosterOf(['fresh-new']))
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(
    (await service.getState()).inactiveClaudeAccounts.find((a) => a.accountId === 'fresh-new')
      ?.rateLimits?.session?.usedPercent
  ).toBe(77)
})
