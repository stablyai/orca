import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { setMainHttpClient, type MainHttpClient } from '../../../network/http-client'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { claimClaudeResetGrant, executeClaudeResetGrant } from './claude-reset-grant-client'
import * as A from './claude-usage-admission'
import * as H from './claude-usage-holds'

const cred: { token: string; reads: number; fn: null | (() => Promise<unknown>) } = vi.hoisted(
  () => ({ token: 'tok-a', reads: 0, fn: null })
)
const cliSpy = vi.hoisted(() => vi.fn(async () => '2.1.500'))
vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => (
    (cred.reads += 1),
    (await cred.fn?.()) ?? {
      token: cred.token,
      hasRefreshableCredentials: true,
      source: 'credentials-file'
    }
  ),
  resolveClaudeOAuthCredentialReadOptions: (a?: { configDir: string }) =>
    a && { credentialsFileConfigDir: a.configDir }
}))
vi.mock('../../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => '/bin/cl' }))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: () => cliSpy()
}))

const START = Date.parse('2026-12-10T12:00:00Z')
const FUTURE = '2026-12-12T00:00:00Z'
const PAST = '2026-12-09T00:00:00Z'
let dir: string
const hk = (configDir = dir) => H.resolveClaudeUsageHomeKey({ configDir })
const tick = (ms = 15_000) => vi.setSystemTime(Date.now() + ms)
const pwr = <T = Response>() => Promise.withResolvers<T>()
const authFor = (configDir = dir) => ({
  configDir,
  runtime: 'host' as const,
  envPatch: { CLAUDE_CONFIG_DIR: configDir },
  provenance: 'profile:acct-1',
  readingAccount: { accountId: 'acct-1', runtime: 'host' as const, wslDistro: null }
})
type Opts = Parameters<typeof fetchActiveClaudeRateLimits>[0]
const readBase = (o: Opts = {}) =>
  fetchActiveClaudeRateLimits({ authPreparation: authFor(), includeResetGrants: false, ...o })
const readExp = (o: Opts = {}) => readBase({ explicit: true, ...o })
const readActive = (o: Opts = {}) =>
  fetchActiveClaudeRateLimits({ authPreparation: authFor(), ...o })
const mockHttp = (f: MainHttpClient['fetch']) =>
  setMainHttpClient({
    fetch: async (u, i) => (i?.beforeSend?.(), f(u, i)),
    proxySession: () => null
  })
const ok5 = (u: number, r = FUTURE) =>
  Response.json({ five_hour: { utilization: u, resets_at: r } })
const mkRes = (status: number, body = 'x', ra?: string) =>
  new Response(body, { status, headers: ra ? { 'Retry-After': ra } : undefined })
const g1 = {
  id: 'g1',
  kind: 'session' as const,
  resetsLeft: 1,
  endsAt: Date.parse(FUTURE),
  clears: ['five_hour' as const]
}
const grantRes = (ex = ['five_hour'], extra: Record<string, unknown> = {}) =>
  Response.json({
    cedar_ember: {
      eligible: true,
      exhausted: ex,
      ...extra,
      grants: [{ id: 'g1', resets_left: 1, ends_at: FUTURE, usable_now: true, clears: ex }]
    }
  })
const claim = (requestId: string, token = cred.token) =>
  claimClaudeResetGrant({
    token,
    organizationUuid: 'org-1',
    grantId: 'g1',
    requestId,
    account: { configDir: dir }
  })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  PROXY_ENVIRONMENT_KEYS.forEach((k) => vi.stubEnv(k, ''))
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-adm-'))
  Object.assign(cred, { token: 'tok-a', reads: 0, fn: null })
  void (cliSpy.mockClear(), A.clearClaudeUsageAdmissionForTests())
  H.setClaudeUsageAdmissionRandomForTests(() => 0)
})
afterEach(() => {
  void (A.clearClaudeUsageAdmissionForTests(), setMainHttpClient(null))
  void (vi.useRealTimers(), vi.restoreAllMocks(), vi.unstubAllEnvs())
  rmSync(dir, { recursive: true, force: true })
})

describe('claude usage host admission', () => {
  it('coalesces flights with independent aborts, immediate reentry, A->B->A fencing, and stalled cred recovery', async () => {
    const [baseStarted, baseGate, grantGate] = [pwr<void>(), pwr(), pwr()]
    let [baseCalls, grantCalls, aborted] = [0, 0, false]
    mockHttp((u, i) =>
      String(u).includes('cedar_ember=1')
        ? ((grantCalls += 1), grantGate.promise)
        : ((baseCalls += 1),
          i?.signal?.addEventListener('abort', () => void (aborted = true)),
          baseStarted.resolve(),
          baseGate.promise)
    )
    const acL = new AbortController()
    const leader = readExp({ signal: acL.signal })
    const chat = readExp({ authPreparation: authFor(`${dir}/`) })
    const active = readActive()
    await baseStarted.promise
    await Promise.resolve()
    acL.abort()
    expect([(await leader).error, aborted]).toEqual(['Rate-limit fetch aborted', false])
    baseGate.resolve(ok5(92))
    expect([(await chat).status, baseCalls]).toEqual(['ok', 1])
    await vi.waitFor(() => expect(grantCalls).toBe(1))
    grantGate.resolve(grantRes())
    expect((await active).claudeResetGrants?.grants[0]?.id).toBe('g1')
    tick()
    const [hungStarted, hung] = [pwr<void>(), pwr()]
    let gets = 0
    mockHttp((_u, i) =>
      (gets += 1) === 1
        ? (i?.signal?.addEventListener('abort', () => void (aborted = true)),
          hungStarted.resolve(),
          hung.promise)
        : Promise.resolve(ok5(22))
    )
    const acOnly = new AbortController()
    const only = readBase({ signal: acOnly.signal })
    await hungStarted.promise
    acOnly.abort()
    expect([(await only).error, aborted]).toEqual(['Rate-limit fetch aborted', true])
    expect([(await readBase()).session?.usedPercent, gets]).toEqual([22, 2])
    hung.resolve(ok5(99))
    await Promise.resolve()
    expect((await readBase()).session?.usedPercent).toBe(22)
    tick()
    const [gateAStarted, gateA] = [pwr<void>(), pwr()]
    mockHttp((_u, i) =>
      (new Headers(i?.headers).get('authorization') ?? '').includes('tok-a')
        ? (gateAStarted.resolve(), gateA.promise)
        : Promise.resolve(ok5(44))
    )
    const reqA = readBase()
    await gateAStarted.promise
    cred.token = 'tok-b'
    expect((await readBase()).session?.usedPercent).toBe(44)
    gateA.resolve(ok5(11))
    await reqA
    expect((await readBase()).session?.usedPercent).toBe(44)
    tick()
    let credTry = 0
    const hungCred = pwr<unknown>()
    cred.token = 'tok-ok'
    cred.fn = () => ((credTry += 1) === 1 ? hungCred.promise : Promise.resolve(null))
    const acCred = new AbortController()
    const pHung = readBase({ signal: acCred.signal })
    await vi.waitFor(() => expect(credTry).toBe(1))
    acCred.abort()
    expect((await pHung).error).toBe('Rate-limit fetch aborted')
    expect([(await readBase()).status, credTry]).toEqual(['ok', 2])
  })

  it('enforces 429 floors, no premature decay on grant failure, preserved grant retryAtMs, and safe local messages', async () => {
    const out: H.ClaudeUsageAdmissionOutcome[] = []
    let nextResp: () => Response = () => mkRes(429, 'SECRET_429')
    let fetches = 0
    mockHttp(async () => ((fetches += 1), nextResp()))
    H.setClaudeUsageAdmissionRandomForTests(() => 1)
    const s1 = await readBase({ onAdmissionOutcome: (o) => out.push(o) })
    expect(s1.usageMetadata?.retryAtMs).toBe(START + 360_000)
    expect([out.at(-1), H.getClaudeUsageHostDenialCount()]).toEqual(['fresh-http-denial', 1])
    expect(s1.error).not.toContain('SECRET_429')
    const credsBefore = cred.reads
    cred.token = 'tok-rotated'
    const held = await readExp({ onAdmissionOutcome: (o) => out.push(o) })
    expect([fetches, cred.reads, out.at(-1)]).toEqual([1, credsBefore, 'cached-429-hold'])
    expect(held.usageMetadata?.retryAtMs).toBe(s1.usageMetadata?.retryAtMs)
    expect(held.error).not.toContain('SECRET_429')
    H.setClaudeUsageAdmissionRandomForTests(() => 0)
    let t = START + 360_001
    const floors = [
      ['0', 900_000],
      ['bad', 1_800_000],
      ['200000', 86_400_000]
    ] as const
    for (const [hdr, d] of floors) {
      vi.setSystemTime(t)
      nextResp = () => mkRes(429, 'limit', hdr)
      expect((await readBase()).usageMetadata?.retryAtMs).toBe(t + d)
      t += d + 1
    }
    vi.setSystemTime(t)
    nextResp = () => ok5(20)
    expect([(await readBase()).status, (await readBase()).status]).toEqual(['ok', 'ok'])
    vi.setSystemTime(t + 11_000)
    nextResp = () => mkRes(429)
    expect((await readBase()).usageMetadata?.retryAtMs).toBe(t + 3_611_000)
    void (A.clearClaudeUsageAdmissionForTests(), H.setClaudeUsageAdmissionRandomForTests(() => 0))
    vi.setSystemTime(START)
    const baseHold = pwr()
    mockHttp((u) =>
      String(u).includes('cedar_ember=1')
        ? Promise.resolve(mkRes(429, 'SECRET_G'))
        : baseHold.promise
    )
    const [chatP, activeP] = [readExp(), readActive({ explicit: true })]
    await Promise.resolve()
    baseHold.resolve(ok5(95))
    const [chatR, activeR] = await Promise.all([chatP, activeP])
    expect([chatR.status, activeR.status]).toEqual(['ok', 'ok'])
    expect(activeR.usageMetadata?.retryAtMs).toBe(START + 300_000)
    vi.setSystemTime(START + 300_001)
    mockHttp(async (u) => (String(u).includes('cedar_ember=1') ? mkRes(503) : ok5(95)))
    expect((await readActive({ explicit: true })).status).toBe('ok')
    vi.setSystemTime(START + 312_000)
    mockHttp(async () => mkRes(429))
    expect((await readBase()).usageMetadata?.retryAtMs).toBe(START + 1_212_000)
  })

  it('holds 401/403/400 without leaking secrets, keeps 65+ homes isolated, and normalizes path aliases', async () => {
    let fetches = 0
    const bodyGate = pwr<void>()
    mockHttp(async () => {
      if ((fetches += 1) !== 1) {
        return ok5(15)
      }
      const res = mkRes(401, '{"error":{"message":"Token revoked SECRET_XYZ"}}')
      const orig = res.json.bind(res)
      res.json = async () => (await bodyGate.promise, orig())
      return res
    })
    const ac = new AbortController()
    const first = readBase({ signal: ac.signal })
    await vi.waitFor(() => expect(fetches).toBe(1))
    ac.abort()
    const held401 = await readExp()
    expect((await first).error).toBe('Rate-limit fetch aborted')
    expect([held401.status, fetches, held401.error?.includes('SECRET_XYZ')]).toEqual([
      'error',
      1,
      false
    ])
    bodyGate.resolve()
    await vi.waitFor(async () => {
      const r = await readExp()
      expect(r.usageMetadata?.failureKind).toBe('missing-credentials')
      expect(r.error).not.toContain('SECRET_XYZ')
    })
    cred.token = 'tok-b'
    const okB = await readBase()
    cred.token = 'tok-a'
    expect([okB.status, (await readBase()).status, fetches]).toEqual(['ok', 'error', 2])
    A.clearClaudeUsageAdmissionForTests()
    fetches = 0
    cred.token = 'tok-400'
    mockHttp(async () =>
      (fetches += 1) === 1 ? mkRes(400, '{"error":{"message":"SECRET_400"}}') : ok5(33)
    )
    const r400 = await readBase()
    expect(r400.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(r400.error).not.toContain('SECRET_400')
    expect([(await readExp()).status, fetches]).toEqual(['error', 1])
    tick(10_000)
    expect((await readBase()).status).toBe('error')
    expect([(await readExp()).status, fetches]).toEqual(['ok', 2])
    A.clearClaudeUsageAdmissionForTests()
    let calls = 0
    mockHttp(async () => ((calls += 1), ok5(10)))
    for (let i = 0; i < 65; i += 1) {
      H.recordClaudeHttpDenialSync(hk(`/tmp/home-${i}`), 'dig-1', 'base', 401)
      void (i < 35 && H.recordClaudeHttpDenialSync(hk('/tmp/home-0'), `d-${i}`, 'base', 401))
    }
    expect(() => A.invalidateClaudeUsageCacheForReset(hk('/tmp/home-65'))).not.toThrow()
    const h0 = hk('/tmp/home-0')
    expect(Boolean(H.checkClaudeEndpointHold(h0, 'd-0', 'base', true))).toBe(true)
    expect(Boolean(H.checkClaudeEndpointHold(h0, 'd-34', 'base', true))).toBe(true)
    expect((await readBase({ authPreparation: authFor('/tmp/home-66') })).status).toBe('ok')
    expect(calls).toBe(1)
    const wslA = hk('\\\\wsl.localhost\\Ubuntu\\home\\Me\\.claude')
    expect([hk('/x') === hk('/x/./'), hk('/x') === hk('/x ')]).toEqual([true, false])
    expect(wslA).toBe(hk('\\\\wsl.localhost\\ubuntu\\home\\Me\\.claude'))
    expect(wslA).not.toBe(hk('\\\\wsl.localhost\\ubuntu\\home\\me\\.claude'))
  })

  it('reuses 10s cache, fences POST claim, restores base on 400/401, checks beforeSend, and skips creds on held execute', async () => {
    let [baseCalls, postCalls] = [0, 0]
    const slow = pwr()
    mockHttp((_u, init) =>
      init?.method === 'POST'
        ? ((postCalls += 1), Promise.resolve(Response.json({ result: 'reset', resets_left: 1 })))
        : (baseCalls += 1) === 2
          ? slow.promise
          : Promise.resolve(ok5(baseCalls === 1 ? 42 : 0))
    )
    const r1 = await readBase()
    vi.setSystemTime(START + 20_000)
    expect((await readBase({ requestedAt: START + 2_000 })).updatedAt).toBe(r1.updatedAt)
    expect(baseCalls).toBe(1)
    const preClaim = readBase()
    await vi.waitFor(() => expect(baseCalls).toBe(2))
    expect([await claim('req-1'), postCalls]).toEqual(['reset', 1])
    slow.resolve(ok5(100))
    await preClaim
    expect([(await readBase()).session?.usedPercent, baseCalls]).toEqual([0, 3])
    let [cancelled, getAfter] = [false, 0]
    mockHttp(async (_u, init) => {
      if (init?.method !== 'POST') {
        return ((getAfter += 1), ok5(88))
      }
      const res = mkRes(400)
      const cancel = res.body!.cancel.bind(res.body)
      res.body!.cancel = () => ((cancelled = true), cancel())
      return res
    })
    expect([await claim('req-400'), cancelled]).toEqual(['failed', true])
    expect([(await readBase()).session?.usedPercent, getAfter]).toEqual([0, 0])
    mockHttp(async (_u, i) => (i?.method === 'POST' ? mkRes(401) : ((getAfter += 1), ok5(77))))
    expect(await claim('req-401', 'tok-bad')).toBe('authError')
    expect([(await readBase()).session?.usedPercent, getAfter]).toEqual([0, 0])
    let networkSent = 0
    const raceFetch: MainHttpClient['fetch'] = async (_u, i) => (
      H.recordClaudeHttpDenialSync(hk(), 'x', 'base', 429),
      i?.beforeSend?.(),
      (networkSent += 1),
      Response.json({ result: 'reset' })
    )
    setMainHttpClient({ fetch: raceFetch, proxySession: () => null })
    expect([await claim('req-race'), networkSent]).toEqual(['rateLimited', 0])
    const credsBefore = cred.reads
    const no = () => false
    const noop = async () => {}
    const read = () => ({
      ...r1,
      claudeResetGrants: { exhausted: ['five_hour' as const], grants: [g1] }
    })
    const execRes = await executeClaudeResetGrant({
      grantId: 'g1',
      requestId: 'req-exec',
      signal: new AbortController().signal,
      isStale: no,
      isStopped: no,
      isChargedAccountActive: no,
      resolveAuthPreparation: async () => authFor(),
      getCurrentReading: read,
      getNetworkProxySettings: () => undefined,
      refreshClaude: noop,
      invalidateChargedAccountCache: noop,
      getState: () => Promise.reject(new Error('unused'))
    })
    expect([execRes.outcome, cred.reads]).toEqual(['rateLimited', credsBefore])
  })
  it('gates automatic reset grants strictly on >=90% or matching non-expired prior evidence', async () => {
    const urls: string[] = []
    mockHttp(async (u) => {
      urls.push(String(u))
      return String(u).includes('cedar_ember=1')
        ? grantRes(['seven_day'], { at_limit: true })
        : Response.json({ seven_day: { utilization: 89, resets_at: FUTURE } })
    })
    await readActive()
    expect(urls).toEqual(['https://api.anthropic.com/api/oauth/usage'])
    expect(cliSpy).not.toHaveBeenCalled()
    const expR = await readActive({ explicit: true })
    expect(expR.claudeResetGrants?.grants[0]?.id).toBe('g1')
    vi.setSystemTime(START + 11_000)
    urls.length = 0
    const ev = await readActive({ previousReading: expR })
    expect(urls.some((u) => u.includes('cedar_ember=1'))).toBe(true)
    const baseOk = { ...ev, claudeResetGrants: undefined }
    const check = (o: Partial<Parameters<typeof H.isClaudeResetGrantEligible>[1]>) =>
      H.isClaudeResetGrantEligible(baseOk, {
        authProvenance: 'profile:acct-1',
        readingAccount: authFor().readingAccount,
        previousReading: ev,
        now: START + 11_000,
        ...o
      })
    const past = { ...ev, weekly: { ...ev.weekly!, resetsAt: Date.parse(PAST) } }
    const opus = {
      ...ev,
      claudeResetGrants: { ...ev.claudeResetGrants!, exhausted: ['seven_day_opus' as const] }
    }
    expect(check({ authProvenance: 'profile:other' })).toBe(false)
    expect(check({ previousReading: past })).toBe(false)
    expect(check({ previousReading: opus })).toBe(false)
  })
})
