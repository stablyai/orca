import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getMainHttpClient, setMainHttpClient } from '../../network/http-client'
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

const actualOAuth: { fn?: typeof fetchClaudeOAuthUsage } = vi.hoisted(() => ({}))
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
vi.mock('../providers/claude/claude-oauth-usage-request', async (importOriginal) => {
  const actual = await importOriginal<{ fetchClaudeOAuthUsage: typeof fetchClaudeOAuthUsage }>()
  actualOAuth.fn = actual.fetchClaudeOAuthUsage
  return { ...actual, fetchClaudeOAuthUsage: vi.fn() }
})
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
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => '/bin/cl' }))
vi.mock('../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => '2.1.500'
}))

const start = Date.parse('2026-11-28T12:00:00Z')
const HOST = { runtime: 'host' as const, wslDistro: null }
const authOf = (dir: string, wslDistro?: string) => ({
  ...(wslDistro ? { runtime: 'wsl' as const, wslDistro } : {}),
  configDir: dir,
  envPatch: { CLAUDE_CONFIG_DIR: dir },
  provenance: 'managed' as const
})
const setToks = (ids: readonly string[]) =>
  ids.forEach((id) => testState.tokensByDir.set(`/accounts/${id}`, `tok-${id}`))
const setIds = (s: RateLimitService, ids: string, toks = false) => {
  const list = ids.split(' ')
  if (toks) {
    setToks(list)
  }
  s.setInactiveClaudeAccountsResolver(() => list.map((id) => ({ id })))
}
const open = (s: RateLimitService, f = false) => s.fetchInactiveClaudeAccountsOnOpen(false, f)
const mkList = (p: string, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const id = `${p}-${i}`
    return (testState.tokensByDir.set(`/accounts/${id}`, `tok-${id}`), { id })
  })
const readActive = (dir: string, explicit: boolean, signal?: AbortSignal) =>
  fetchActiveClaudeRateLimits({
    authPreparation: authOf(dir),
    includeResetGrants: false,
    explicit,
    signal
  })
const rowOf = async (s: RateLimitService, id: string) =>
  (await s.getState()).inactiveClaudeAccounts.find((a) => a.accountId === id)?.rateLimits
const errOf = (s: number, ra?: number) => new OAuthUsageError(`err ${s}`, s, true, ra)
const def = <T = void>() => Promise.withResolvers<T>()
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const json200 = (u: number) =>
  new Response(JSON.stringify({ five_hour: { utilization: u } }), { status: 200 })
const useClock = (t = start) => void (vi.useFakeTimers(), vi.setSystemTime(t))
const resetRun = () =>
  void (clearClaudeUsageAdmissionForTests(), vi.mocked(fetchClaudeOAuthUsage).mockReset())
const okUsage = (usedPercent: number, updatedAt = Date.now()): ProviderRateLimits => ({
  provider: 'claude',
  session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt,
  error: null,
  status: 'ok'
})
const tmpRoots: string[] = []

afterEach(() => {
  setMainHttpClient(null)
  clearClaudeUsageAdmissionForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  testState.token = 'expired-token'
  testState.tokensByDir.clear()
  testState.dirByAccountId.clear()
  testState.expiresAt = Date.parse('2026-11-28T11:00:00Z')
  tmpRoots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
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

it('paces distinct real dispatches by 2s, never parks interactive work, stops on 3rd-of-5 denial without stuck rows, and skips cached 401 without starving siblings', async () => {
  useClock()
  const [service, mock] = [new RateLimitService(), vi.mocked(fetchClaudeOAuthUsage)]
  void (testState.dirByAccountId.set('a1-alias', '/accounts/a1'), setToks(['a1', 'a2', 'a3']))
  setIds(service, 'a1 a1-alias a2 a3')
  const times: [string, number][] = []
  const pct = (t: string) => (t === 'tok-a1' ? 11 : t === 'tok-a2' ? 22 : 33)
  mock.mockImplementation(async (t) => (times.push([t, Date.now() - start]), okUsage(pct(t))))
  const pass = open(service)
  await tick(0)
  expect(times).toEqual([['tok-a1', 0]])
  await (await tick(500), readActive('/accounts/a2', true))
  expect(times).toEqual([
    ['tok-a1', 0],
    ['tok-a2', 500]
  ])
  await (await tick(INACTIVE_CLAUDE_PACING_MS - 500), pass)
  expect(times).toEqual([
    ['tok-a1', 0],
    ['tok-a2', 500],
    ['tok-a3', INACTIVE_CLAUDE_PACING_MS]
  ])
  expect((await service.getState()).inactiveClaudeAccounts.every((a) => !a.isFetching)).toBe(true)

  const svc2 = (resetRun(), new RateLimitService())
  const dispatched: string[] = []
  setIds(svc2, 'acc-1 acc-2 acc-3 acc-4 acc-5', true)
  mock.mockImplementation(
    async (t) => (dispatched.push(t), t === 'tok-acc-3' ? Promise.reject(errOf(401)) : okUsage(25))
  )
  const pass1 = open(svc2)
  await (await tick(10_000), pass1)
  expect(dispatched).toEqual(['tok-acc-1', 'tok-acc-2', 'tok-acc-3'])
  expect((await svc2.getState()).inactiveClaudeAccounts.some((a) => a.isFetching)).toBe(false)
  expect((await rowOf(svc2, 'acc-3'))?.status).toBe('error')
  void ((dispatched.length = 0), vi.setSystemTime(start + 70_000))
  const pass2 = open(svc2)
  await (await tick(10_000), pass2)
  expect(dispatched).toEqual(['tok-acc-1', 'tok-acc-2', 'tok-acc-4', 'tok-acc-5'])
  expect((await rowOf(svc2, 'acc-5'))?.session?.usedPercent).toBe(25)
})

it('stops mid-pass on overlapping chat denial, respects active fresh vs cached 401, ignores stale active error in readsByHome, scales O(1) at 50, and bounds warm frames at <=101 / cached 401 at 0', async () => {
  useClock()
  const [service, mock] = [new RateLimitService(), vi.mocked(fetchClaudeOAuthUsage)]
  setToks('active b1 b2 s1 s2 chat'.split(' '))
  service.setClaudeAuthPreparationResolver(async () => authOf('/accounts/active'))
  setIds(service, 'b1 b2')
  mock.mockImplementation(async (t) =>
    t === 'tok-active' ? Promise.reject(errOf(401)) : okUsage(30)
  )
  await (await service.refreshClaudeForTarget(HOST, true), open(service, true))
  expect(mock).toHaveBeenCalledTimes(1)
  await service.refreshClaudeForTarget(HOST, true)
  const siblingPass = open(service, true)
  await (await tick(INACTIVE_CLAUDE_PACING_MS), siblingPass)
  expect(mock).toHaveBeenCalledTimes(3)

  testState.dirByAccountId.set('active-alias', '/accounts/active')
  testState.tokensByDir.set('/accounts/active', 'tok-active-rotated')
  void (setIds(service, 'active-alias'), vi.setSystemTime(start + 70_000))
  await open(service)
  expect((await rowOf(service, 'active-alias'))?.session?.usedPercent).toBe(30)

  void (resetRun(), testState.dirByAccountId.clear(), setIds(service, 's1 s2'))
  mock.mockImplementation(async (t) =>
    t === 'tok-chat' ? Promise.reject(errOf(403)) : okUsage(42)
  )
  vi.setSystemTime(start + 140_000)
  const overlapped = open(service)
  await tick(500)
  await readActive('/accounts/chat', true)
  await (await tick(INACTIVE_CLAUDE_PACING_MS), overlapped)
  expect(mock.mock.calls.map(([t]) => t)).toEqual(['tok-s1', 'tok-chat'])
  expect((await service.getState()).inactiveClaudeAccounts.map((a) => a.accountId)).toEqual(['s1'])

  const roster = (resetRun(), mock.mockResolvedValue(okUsage(50)), vi.fn(() => mkList('r', 50)))
  void (service.setInactiveClaudeAccountsResolver(roster), vi.setSystemTime(start + 210_000))
  const abortedPass = open(service)
  await (await tick(500), service.stop(), abortedPass)
  expect(roster).toHaveBeenCalledTimes(1)
  expect((await service.getState()).inactiveClaudeAccounts.some((a) => a.isFetching)).toBe(false)

  const [warmSvc, accounts] = (resetRun(), [new RateLimitService(), mkList('w', 100)])
  warmSvc.setInactiveClaudeAccountsResolver(() => accounts)
  let [pct, frames, heldFrames] = [10, 0, 0]
  mock.mockImplementation(async () => okUsage(pct))
  const warmPass = open(warmSvc)
  await (await tick(100 * INACTIVE_CLAUDE_PACING_MS), warmPass)
  const unsub = warmSvc.onStateChange(() => void (frames += 1))
  void ((pct = 20), vi.setSystemTime(Date.now() + 61_000))
  const secondPass = open(warmSvc)
  await (await tick(100 * INACTIVE_CLAUDE_PACING_MS), await secondPass, tick(0))
  unsub()
  expect(frames).toBeLessThanOrEqual(101)
  expect((await warmSvc.getState()).inactiveClaudeAccounts.every((a) => !a.isFetching)).toBe(true)

  const [heldService, heldIds] = (resetRun(), [new RateLimitService(), ['h0', 'h1', 'h2']])
  setIds(heldService, 'h0 h1 h2', true)
  for (const id of heldIds) {
    await (mock.mockRejectedValueOnce(errOf(401)), readActive(`/accounts/${id}`, false))
  }
  await (await open(heldService), tick(0))
  const unsubHeld = heldService.onStateChange(() => void (heldFrames += 1))
  void (mock.mockClear(), vi.setSystemTime(Date.now() + 61_000))
  await (await open(heldService), tick(0))
  unsubHeld()
  expect([mock.mock.calls.length, heldFrames]).toEqual([0, 0])
})

it('cancels before send on mid-prep denial or cancelled interactive joiner, and skips pacing on real Node socks5 proxy rejection', async () => {
  useClock()
  const [service, mock] = [new RateLimitService(), vi.mocked(fetchClaudeOAuthUsage)]
  void (setIds(service, 'p1 p2', true), setToks(['c1', 'c2']))
  let sends = 0
  mock.mockImplementationOnce(async (_t, _s, _a, hooks) => {
    await Promise.resolve()
    recordClaudeHttpDenialSync('host:/accounts/other', 'other-dig', 'base', 403)
    hooks?.onBeforeDispatch?.()
    return ((sends += 1), okUsage(10))
  })
  await open(service)
  expect([sends, (await service.getState()).inactiveClaudeAccounts]).toEqual([0, []])

  for (const abortJoiner of [true, false]) {
    clearClaudeUsageAdmissionForTests()
    const [id, entered, gate, ac] = [abortJoiner ? 'c1' : 'c2', def(), def(), new AbortController()]
    let gets = 0
    const fetch = async (_u: string, init?: { beforeSend?: () => void }) => {
      await (entered.resolve(), gate.promise)
      return (init?.beforeSend?.(), (gets += 1), json200(15))
    }
    void (
      setMainHttpClient({ fetch, proxySession: () => null }),
      mock.mockImplementation(actualOAuth.fn!)
    )
    const sub = new RateLimitService()
    setIds(sub, id)
    const inactiveP = open(sub)
    await entered.promise
    const joinerP = readActive(`/accounts/${id}`, true, ac.signal)
    await tick(0)
    if (abortJoiner) {
      await (ac.abort(), joinerP)
    }
    recordClaudeHttpDenialSync('host:/accounts/other', 'other', 'base', 403)
    await (gate.resolve(), abortJoiner ? inactiveP : Promise.all([inactiveP, joinerP]))
    expect(gets).toBe(abortJoiner ? 0 : 1)
  }

  void (setMainHttpClient(null), clearClaudeUsageAdmissionForTests())
  'HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy'
    .split(' ')
    .forEach((k) => vi.stubEnv(k, ''))
  const root = mkdtempSync(join(tmpdir(), 'claude-socks5-'))
  tmpRoots.push(root)
  const mkDir = (name: string, proxy?: string) => {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    if (proxy) {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { https_proxy: proxy } }))
    }
    void (testState.dirByAccountId.set(name, dir), testState.tokensByDir.set(dir, `tok-${name}`))
  }
  const [socks, t0] = ['socks5://probe.invalid:1080', start + 120_000]
  void (mkDir('bad1', socks), mkDir('bad2', socks), mkDir('ok1'), mkDir('ok2'))
  void (vi.setSystemTime(t0), mock.mockImplementation(actualOAuth.fn!))
  const proxySpy = vi.spyOn(getMainHttpClient(), 'fetchThroughProxy')
  const [fetchTimes, ok1Sent]: [number[], PromiseWithResolvers<void>] = [[], def()]
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    void (fetchTimes.push(Date.now() - t0), ok1Sent.resolve())
    return json200(20)
  })
  const proxySvc = new RateLimitService()
  setIds(proxySvc, 'bad1 bad2 ok1 ok2')
  const sweep = open(proxySvc)
  await (await ok1Sent.promise, await tick(0), await tick(INACTIVE_CLAUDE_PACING_MS), sweep)
  expect([proxySpy.mock.calls.length, fetchTimes]).toEqual([1, [0, INACTIVE_CLAUDE_PACING_MS]])

  void (mkDir('bad3', 'socks5://cancel.invalid:1080'), proxySpy.mockClear(), fetchSpy.mockClear())
  void (vi.setSystemTime(t0 + 70_000), setIds(proxySvc, 'bad3'))
  const cancelP = open(proxySvc)
  await (await Promise.resolve(),
  recordClaudeHttpDenialSync('host:/accounts/other2', 'other2', 'base', 403),
  cancelP)
  expect([proxySpy.mock.calls.length, fetchSpy.mock.calls.length]).toEqual([0, 0])
})

it('preserves active denial across overlaps/chat/sibling-eviction, clears on target switch, preserves sweep 429 across interrupted body, scopes chat 429s, blocks denied queued drains, preserves alias timestamps, and resets debounce on resolver change', async () => {
  useClock()
  setClaudeUsageAdmissionRandomForTests(() => 0)
  const [service, mock] = [new RateLimitService(), vi.mocked(fetchClaudeOAuthUsage)]
  setToks('active b1 b2 backup wsl chat chat-rl q1 q2 q3 denied r1 r2 r3 dup fresh-new'.split(' '))
  service.setClaudeAuthPreparationResolver(async () => authOf('/accounts/active'))
  setIds(service, 'b1 b2')
  const sent: string[] = []
  const [activeStarted, activeGate] = [def(), def<ProviderRateLimits>()]
  mock.mockImplementation(
    async (t) => (
      sent.push(t),
      t === 'tok-active' ? (activeStarted.resolve(), activeGate.promise) : okUsage(35)
    )
  )

  const pair = Promise.all([
    service.refreshClaudeForTarget(HOST, true),
    service.refreshClaudeForTarget(HOST, true)
  ])
  await (await activeStarted.promise, activeGate.reject(errOf(401)), pair)
  await readActive('/accounts/chat', true)
  const afterEvict = async (base: string[]) => {
    void (setIds(service, 'b1'), service.evictInactiveClaudeCache('b2'))
    await (await service.refreshForClaudeAccountChange(undefined, HOST), open(service, true))
    expect(sent).toEqual(base)
    await (await service.refreshClaudeForTarget(HOST, true), open(service, true))
    expect(sent).toEqual([...base, 'tok-b1'])
  }
  await afterEvict(['tok-active', 'tok-chat'])

  const intrMock = (tok: string, st: number, ra?: number) => {
    const [hdr, body] = [def(), def()]
    const headers = ra ? { 'retry-after': String(ra / 1000) } : undefined
    mock.mockImplementation(async (t, _s, _a, hooks) => {
      sent.push(t)
      if (t !== tok) {
        return okUsage(35)
      }
      hooks?.onHttpErrorResponse?.(new Response(null, { status: st, headers }))
      await (hdr.resolve(), body.promise)
      throw errOf(st, ra)
    })
    return [hdr, body] as const
  }

  void (resetRun(), setIds(service, 'b1 b2'), (sent.length = 0))
  const [actHdr, actBody] = intrMock('tok-active', 401)
  const intrP = service.refreshClaudeForTarget(HOST, true)
  await actHdr.promise
  void (setIds(service, 'b1'), service.evictInactiveClaudeCache('b2'))
  const chgP = service.refreshForClaudeAccountChange(undefined, HOST)
  await (await (actBody.resolve(), Promise.all([intrP, chgP])), open(service, true))
  expect(sent).toEqual(['tok-active'])
  await (await service.refreshClaudeForTarget(HOST, true), open(service, true))
  expect(sent).toEqual(['tok-active', 'tok-b1'])

  void (resetRun(), setIds(service, 'b1 b2'), (sent.length = 0))
  mock.mockImplementation(actualOAuth.fn!)
  let [gOn, gGo, wsl401]: [PromiseWithResolvers<void>?, PromiseWithResolvers<void>?, boolean?] = []
  const gFetch = async (u: string, i?: RequestInit) => {
    const g = u.includes('cedar_ember')
    const tok = new Headers(i?.headers).get('authorization')?.slice(7) ?? ''
    await (g && gGo && (gOn?.resolve(), gGo.promise))
    sent.push(g ? `${tok}:g` : tok)
    const st = g ? 400 : wsl401 && tok === 'tok-wsl' ? 401 : 200
    return st === 200 ? json200(20) : new Response(null, { status: st })
  }
  setMainHttpClient({ fetch: gFetch, proxySession: () => null })
  const WSL = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
  const seq = ['tok-active', 'tok-active:g', 'tok-wsl']
  await (await service.refreshClaudeForTarget(HOST, true), afterEvict(seq.slice(0, 2)))
  for (const mode of [null, false, true] as const) {
    const s = (resetRun(), (sent.length = 0), new RateLimitService())
    s.setClaudeAuthPreparationResolver(async (t) =>
      authOf(t?.runtime === 'wsl' ? '/accounts/wsl' : '/accounts/active', t?.wslDistro ?? undefined)
    )
    void (setIds(s, 'backup'), mock.mockImplementation(actualOAuth.fn!))
    ;[gOn, gGo, wsl401] = mode === null ? [] : [def(), def(), mode]
    const hostP = s.refreshClaudeForTarget(HOST, true)
    if (mode === null) {
      await (await hostP, await s.refreshClaudeForTarget(HOST), open(s, true))
      expect(sent).toEqual(seq.slice(0, 2))
    } else {
      await gOn!.promise
    }
    const wslP =
      (vi.setSystemTime(Date.now() + 1_000), s.refreshClaudeForTarget(WSL, Boolean(mode)))
    await (await (gGo?.resolve(), (gGo = undefined), Promise.all([hostP, wslP])), open(s, true))
    expect(sent).toEqual(mode ? seq : [...seq, 'tok-backup'])
  }
  void (setMainHttpClient(null), (sent.length = 0))
  const chatRl = (t: string) =>
    t === 'tok-chat-rl' ? Promise.reject(errOf(429, 300_000)) : okUsage(44)
  mock.mockImplementation(async (t) => (sent.push(t), chatRl(t)))
  await (await readActive('/accounts/chat-rl', true),
  vi.setSystemTime(start + 70_000),
  open(service))
  expect(sent).toEqual(['tok-chat-rl', 'tok-b1'])

  void (clearClaudeUsageAdmissionForTests(), setClaudeUsageAdmissionRandomForTests(() => 0))
  const rlSvc = ((sent.length = 0), new RateLimitService())
  setIds(rlSvc, 'r1 r2 r3')
  const [hdrSeen, bodyGate] = intrMock('tok-r1', 429, 900_000)
  const tRl = (vi.setSystemTime(start + 140_000), start + 140_000)
  const rlPass = open(rlSvc)
  await (await hdrSeen.promise, tick(100))
  await (setIds(rlSvc, 'r2 r1'), rlSvc.evictInactiveClaudeCache('r3'), bodyGate.resolve(), rlPass)
  await (vi.setSystemTime(tRl + 70_000), open(rlSvc, true))
  expect(sent).toEqual(['tok-r1'])

  void (clearClaudeUsageAdmissionForTests(), (sent.length = 0), setIds(service, 'q1 q2 q3'))
  mock.mockImplementation(
    async (t) => (sent.push(t), t === 'tok-denied' ? Promise.reject(errOf(401)) : okUsage(60))
  )
  vi.setSystemTime(start + 210_000)
  const p = open(service)
  await (await tick(500), readActive('/accounts/denied', false))
  void (setIds(service, 'q1 q2'), service.evictInactiveClaudeCache('q3'))
  const queuedForce = open(service, true)
  await (await tick(INACTIVE_CLAUDE_PACING_MS * 2), Promise.all([p, queuedForce]))
  expect(sent).toEqual(['tok-q1', 'tok-denied'])

  void (clearClaudeUsageAdmissionForTests(), (sent.length = 0))
  testState.dirByAccountId.set('dup-alias', '/accounts/dup')
  mock.mockImplementation(async (t) => (sent.push(t), Promise.reject(errOf(401))))
  const tBase = start + 280_000
  await (setIds(service, 'dup dup-alias'), vi.setSystemTime(tBase), open(service))
  await (vi.setSystemTime(tBase + 61_000), open(service))
  const aliasAt61 = (await rowOf(service, 'dup-alias'))?.updatedAt
  await (vi.setSystemTime(tBase + 122_000), open(service))
  expect([sent, (await rowOf(service, 'dup'))?.updatedAt]).toEqual([['tok-dup'], tBase])
  expect((await rowOf(service, 'dup-alias'))?.updatedAt).toBe(aliasAt61)

  testState.dirByAccountId.clear()
  void (mock.mockResolvedValue(okUsage(77)), setIds(service, 'fresh-new'))
  await open(service, true)
  expect((await rowOf(service, 'fresh-new'))?.session?.usedPercent).toBe(77)
})

it('retries held 400s only when forced, after every other login, in turns, and once after an unforced pass skipped them', async () => {
  useClock()
  const mock = vi.mocked(fetchClaudeOAuthUsage)
  const failing = new Map<string, number>()
  let sent: string[] = []
  mock.mockImplementation(async (t) => {
    sent.push(t)
    return failing.has(t) ? Promise.reject(errOf(failing.get(t)!)) : okUsage(25)
  })
  const passAt = async (s: RateLimitService, sec: number, ...forces: boolean[]) => {
    vi.setSystemTime(start + sec * 1_000)
    sent = []
    const sweeps = Promise.all(forces.map((force) => open(s, force)))
    await (await tick(INACTIVE_CLAUDE_PACING_MS * 4), sweeps)
    return sent
  }

  const service = new RateLimitService()
  setIds(service, 'bad1 bad2 back good', true)
  void ['bad1', 'bad2', 'back'].forEach((id) => failing.set(`tok-${id}`, 400))
  for (const pass of [0, 1, 2]) {
    await passAt(service, pass * 120, false)
  }
  failing.delete('tok-back')
  expect(await passAt(service, 360, false)).toEqual(['tok-good'])
  expect((await rowOf(service, 'back'))?.status).toBe('error')
  // The open above skipped the held logins, so one Refresh inside its debounce may ask for them alone.
  expect(await passAt(service, 375, true)).toEqual(['tok-bad1'])
  expect(await passAt(service, 390, true)).toEqual([])
  expect(await passAt(service, 480, true)).toEqual(['tok-good', 'tok-bad2'])
  // A Refresh that joins a running open still gets its retry.
  expect(await passAt(service, 600, false, true)).toEqual(['tok-good', 'tok-back', 'tok-bad1'])
  expect(await rowOf(service, 'back')).toMatchObject({
    status: 'ok',
    session: { usedPercent: 25 }
  })

  const renewed = (clearClaudeUsageAdmissionForTests(), new RateLimitService())
  setIds(renewed, 'bad idle', true)
  void (failing.set('tok-bad', 400), failing.set('tok-idle', 401))
  for (const pass of [10, 11]) {
    await passAt(renewed, pass * 120, false)
  }
  testState.tokensByDir.set('/accounts/idle', 'tok-idle-new')
  expect(await passAt(renewed, 1_440, true)).toEqual(['tok-idle-new', 'tok-bad'])
  expect((await rowOf(renewed, 'idle'))?.status).toBe('ok')
})
