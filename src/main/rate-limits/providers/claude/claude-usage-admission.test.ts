import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { setMainHttpClient, type MainHttpClient } from '../../../network/http-client'
import { RateLimitService } from '../../service/rate-limit-service'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { claimClaudeResetGrant } from './claude-reset-grant-client'
import * as A from './claude-usage-admission'
import * as H from './claude-usage-holds'

const cred: { token: string; reads: number; fn: null | (() => Promise<unknown>) } = vi.hoisted(
  () => ({ token: 'tok-a', reads: 0, fn: null })
)
const cliSpy = vi.hoisted(() => vi.fn(async () => '2.1.500'))
vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => (
    (cred.reads += 1),
    (await cred.fn?.()) ?? { token: cred.token, hasRefreshableCredentials: true, source: 'file' }
  ),
  resolveClaudeOAuthCredentialReadOptions: (a?: { configDir: string }) =>
    a && { credentialsFileConfigDir: a.configDir }
}))
vi.mock('../../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => '/bin/cl' }))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: () => cliSpy()
}))

const [START, FUTURE] = [Date.parse('2026-12-10T12:00:00Z'), '2026-12-12T00:00:00Z']
let dir: string
const hk = (d = dir) => H.resolveClaudeUsageHomeKey({ configDir: d })
const tick = (ms = 15_000) => vi.setSystemTime(Date.now() + ms)
const pwr = <T = Response>() => Promise.withResolvers<T>()
const reset = () => (
  A.clearClaudeUsageAdmissionForTests(),
  H.setClaudeUsageAdmissionRandomForTests(() => 0)
)
const auth = (d = dir) => ({
  configDir: d,
  runtime: 'host' as const,
  envPatch: { CLAUDE_CONFIG_DIR: d },
  provenance: 'profile:acct-1',
  readingAccount: { accountId: 'acct-1', runtime: 'host' as const, wslDistro: null }
})
type Opts = Parameters<typeof fetchActiveClaudeRateLimits>[0]
const rB = (o: Opts = {}) =>
  fetchActiveClaudeRateLimits({ authPreparation: auth(), includeResetGrants: false, ...o })
const rE = (o: Opts = {}) => rB({ explicit: true, ...o })
const rA = (o: Opts = {}) => fetchActiveClaudeRateLimits({ authPreparation: auth(), ...o })
const http = (f: MainHttpClient['fetch'], p?: MainHttpClient['fetchThroughProxy']) =>
  setMainHttpClient({
    fetch: async (u, i) => (i?.beforeSend?.(), f(u, i)),
    ...(p ? { fetchThroughProxy: p } : {}),
    proxySession: () => null
  })
const ok5 = (u: number) => Response.json({ five_hour: { utilization: u, resets_at: FUTURE } })
const mkR = (s: number, b = 'x', ra?: string) =>
  new Response(b, { status: s, headers: ra ? { 'Retry-After': ra } : undefined })
const gRes = (id = 'g1') => {
  const g = { id, resets_left: 1, ends_at: FUTURE, usable_now: true, clears: ['five_hour'] }
  return Response.json({ cedar_ember: { eligible: true, exhausted: ['five_hour'], grants: [g] } })
}
const claim = (requestId: string, token = cred.token) => {
  const account = { configDir: dir }
  return claimClaudeResetGrant({ token, organizationUuid: 'o1', grantId: 'g1', requestId, account })
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  PROXY_ENVIRONMENT_KEYS.forEach((k) => vi.stubEnv(k, ''))
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-adm-'))
  Object.assign(cred, { token: 'tok-a', reads: 0, fn: null })
  void (cliSpy.mockClear(), reset())
})
afterEach(() => {
  void (A.clearClaudeUsageAdmissionForTests(), setMainHttpClient(null))
  void (vi.useRealTimers(), vi.restoreAllMocks(), vi.unstubAllEnvs())
  rmSync(dir, { recursive: true, force: true })
})

describe('claude usage host admission', () => {
  it('coalesces flights, handles reentry, fences A->B->A, bounds stalled creds', async () => {
    const [bStart, bGate, gGate] = [pwr<void>(), pwr(), pwr()]
    let [bCalls, gCalls, ab] = [0, 0, false]
    http((u, i) =>
      String(u).includes('cedar_ember=1')
        ? ((gCalls += 1), gGate.promise)
        : ((bCalls += 1),
          i?.signal?.addEventListener('abort', () => void (ab = true)),
          bStart.resolve(),
          bGate.promise)
    )
    const acL = new AbortController()
    const l = rE({ signal: acL.signal })
    const ch = rE({ authPreparation: auth(`${dir}/`) })
    const act = rA()
    await bStart.promise
    await Promise.resolve()
    acL.abort()
    expect([(await l).error, ab]).toEqual(['Rate-limit fetch aborted', false])
    bGate.resolve(ok5(92))
    expect([(await ch).status, bCalls]).toEqual(['ok', 1])
    await vi.waitFor(() => expect(gCalls).toBe(1))
    gGate.resolve(gRes())
    expect((await act).claudeResetGrants?.grants[0]?.id).toBe('g1')
    tick()
    const [hStart, hung] = [pwr<void>(), pwr()]
    let gets = 0
    http((_u, i) =>
      (gets += 1) !== 1
        ? Promise.resolve(ok5(22))
        : (i?.signal?.addEventListener('abort', () => void (ab = true)),
          hStart.resolve(),
          hung.promise)
    )
    const ac1 = new AbortController()
    const only = rB({ signal: ac1.signal })
    await hStart.promise
    ac1.abort()
    expect([(await only).error, ab]).toEqual(['Rate-limit fetch aborted', true])
    expect([(await rB()).session?.usedPercent, gets]).toEqual([22, 2])
    hung.resolve(ok5(99))
    await Promise.resolve()
    expect((await rB()).session?.usedPercent).toBe(22)
    tick()
    const [gAStart, gateA] = [pwr<void>(), pwr()]
    http((_u, i) =>
      (new Headers(i?.headers).get('authorization') ?? '').includes('tok-a')
        ? (gAStart.resolve(), gateA.promise)
        : Promise.resolve(ok5(44))
    )
    const reqA = rB()
    await gAStart.promise
    cred.token = 'tok-b'
    expect((await rB()).session?.usedPercent).toBe(44)
    gateA.resolve(ok5(11))
    await reqA
    expect((await rB()).session?.usedPercent).toBe(44)
    tick()
    const hungCreds: ReturnType<typeof pwr<unknown>>[] = []
    cred.fn = () => (hungCreds.push(pwr<unknown>()), hungCreds.at(-1)!.promise)
    for (let i = 0; i < 8; i += 1) {
      const ac = new AbortController()
      const pr = rB({ signal: ac.signal })
      await vi.waitFor(() => expect(hungCreds.length).toBe(i + 1))
      ac.abort()
      expect((await pr).error).toBe('Rate-limit fetch aborted')
    }
    expect((await rB()).usageMetadata?.failureKind).toBe('keychain-unavailable')
    expect(hungCreds.length).toBe(8)
    cred.fn = null
    hungCreds[0].resolve(null)
    await vi.waitFor(async () => expect((await rB()).status).toBe('ok'))
  })

  it('enforces 429 floors, sanitizes 429/403, skips proxy backoff on holds', async () => {
    let [fetches, nextR] = [0, () => mkR(429, '{"error":{"message":"Bearer SECRET_429"}}')]
    http(async () => ((fetches += 1), nextR()))
    H.setClaudeUsageAdmissionRandomForTests(() => 1)
    const s1 = await rB()
    expect([s1.usageMetadata?.retryAtMs, s1.error]).toEqual([START + 360_000, H.CLAUDE_USAGE_MSG.r])
    const c0 = cred.reads
    cred.token = 'tok-rotated'
    const held = await rE()
    expect([fetches, cred.reads, held.error]).toEqual([1, c0, H.CLAUDE_USAGE_MSG.r])
    H.setClaudeUsageAdmissionRandomForTests(() => 0)
    let t = START + 360_001
    for (const [hdr, d] of [
      ['0', 900_000],
      ['bad', 1_800_000],
      ['200000', 86_400_000]
    ] as const) {
      vi.setSystemTime(t)
      nextR = () => mkR(429, 'limit', hdr)
      expect((await rB()).usageMetadata?.retryAtMs).toBe(t + d)
      t += d + 1
    }
    vi.setSystemTime(t)
    nextR = () => ok5(20)
    expect([(await rB()).status, (await rB()).status]).toEqual(['ok', 'ok'])
    vi.setSystemTime(t + 11_000)
    nextR = () => mkR(429)
    expect((await rB()).usageMetadata?.retryAtMs).toBe(t + 3_611_000)
    reset()
    vi.setSystemTime(START)
    http(async () => mkR(403, '{"error":{"message":"missing user:profile SECRET_403"}}'))
    const r403 = await rB()
    expect(r403.usageMetadata?.failureKind).toBe('missing-scope')
    expect(r403.error).toBe(H.CLAUDE_USAGE_MSG.s)
    reset()
    http(async (u) => (String(u).includes('cedar_ember=1') ? mkR(429) : ok5(95)))
    const actR = await rA({ explicit: true })
    expect([actR.status, actR.usageMetadata?.retryAtMs]).toEqual(['ok', START + 300_000])
    reset()
    const [dirA, dirB] = [join(dir, 'pa'), join(dir, 'pb')]
    const cfg = JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:7899' } })
    ;[dirA, dirB].forEach(
      (d) => (mkdirSync(d, { recursive: true }), writeFileSync(join(d, 'settings.json'), cfg))
    )
    let pCalls = 0
    http(
      async () => ok5(10),
      async (_p, _u, i) => (
        (pCalls += 1) === 1 && H.recordClaudeHttpDenialSync(hk(dirA), 'x', 'base', 429),
        i?.beforeSend?.(),
        ok5(15)
      )
    )
    const rPA = await rB({ authPreparation: auth(dirA) })
    const rPB = await rB({ authPreparation: auth(dirB) })
    expect([rPA.usageMetadata?.failureKind, rPB.status, pCalls]).toEqual(['rate-limited', 'ok', 2])
  })

  it('holds 401/400, reserves capacity without evicting holds, normalizes aliases', async () => {
    let fetches = 0
    http(async () =>
      (fetches += 1) === 1 ? mkR(401, '{"error":{"message":"Token revoked SECRET_XYZ"}}') : ok5(15)
    )
    const r401 = await rB()
    expect(r401.usageMetadata?.failureKind).toBe('missing-credentials')
    expect(r401.error).not.toContain('SECRET_XYZ')
    expect([(await rE()).status, fetches]).toEqual(['error', 1])
    cred.token = 'tok-b'
    expect((await rB()).status).toBe('ok')
    cred.token = 'tok-a'
    expect([(await rB()).status, fetches]).toEqual(['error', 2])
    reset()
    fetches = 0
    cred.token = 'tok-400'
    http(async () => ((fetches += 1) === 1 ? mkR(400, '{"error":{"message":"SECRET"}}') : ok5(33)))
    const r400 = await rB()
    expect(r400.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(r400.error).not.toContain('SECRET')
    expect([(await rE()).status, fetches]).toEqual(['error', 1])
    tick(65_000)
    expect([(await rB()).status, (await rE()).status, fetches]).toEqual(['error', 'ok', 2])
    reset()
    let calls = 0
    http(async () => ((calls += 1), ok5(10)))
    const h0 = hk('/tmp/h-0')
    H.recordClaudeHttpDenialSync(h0, 'd-400', 'base', 400)
    Array.from({ length: 34 }, (_, i) => H.recordClaudeHttpDenialSync(h0, `d-${i}`, 'base', 401))
    tick(300_001)
    expect(Boolean(H.checkClaudeEndpointHold(h0, 'd-33', 'base', true))).toBe(true)
    expect(Boolean(H.checkClaudeEndpointHold(h0, 'd-400', 'base', false))).toBe(true)
    cred.token = 'tok-healthy'
    expect([(await rB({ authPreparation: auth('/tmp/h-0') })).status, calls]).toEqual(['ok', 1])
    Array.from({ length: 30 }, (_, i) =>
      H.recordClaudeHttpDenialSync(h0, `d-${i + 34}`, 'base', 401)
    )
    expect(H.checkClaudeEndpointHold(h0, 'd-65', 'base', true)?.error.status).toBe(400)
    expect(Boolean(H.checkClaudeEndpointHold(h0, 'd-0', 'base', true))).toBe(true)
    expect((await rB({ authPreparation: auth('/tmp/h-other') })).status).toBe('ok')
    reset()
    calls = 0
    Array.from({ length: 2048 }, (_, i) =>
      H.recordClaudeHttpDenialSync(hk(`/tmp/c-${i}`), 'd1', 'base', 401)
    )
    const over = await rB({ authPreparation: auth('/tmp/c-2049') })
    const kept = Boolean(H.checkClaudeEndpointHold(hk('/tmp/c-0'), 'd1', 'base', true))
    expect([over.usageMetadata?.failureKind, calls, kept]).toEqual(['usage-unavailable', 0, true])
    const wslA = hk('\\\\wsl.localhost\\Ubuntu\\home\\Me\\.claude')
    expect([hk('/x') === hk('/x/./'), hk('/x') === hk('/x ')]).toEqual([true, false])
    expect(wslA).toBe(hk('\\\\wsl.localhost\\ubuntu\\home\\Me\\.claude'))
    expect(wslA).not.toBe(hk('\\\\wsl.localhost\\ubuntu\\home\\me\\.claude'))
  })

  it('unlinks pending GETs on reset, restores refused POSTs, enforces explicit intent', async () => {
    let [bCalls, gCalls, pCalls] = [0, 0, 0]
    const [slowB, slowG] = [pwr(), pwr()]
    http((u, init) =>
      init?.method === 'POST'
        ? ((pCalls += 1), Promise.resolve(Response.json({ result: 'reset', resets_left: 1 })))
        : String(u).includes('cedar_ember=1')
          ? (gCalls += 1) === 1
            ? slowG.promise
            : Promise.resolve(gRes('g2'))
          : (bCalls += 1) === 2
            ? slowB.promise
            : Promise.resolve(ok5(bCalls === 1 ? 95 : 0))
    )
    const r1 = await rB()
    vi.setSystemTime(START + 20_000)
    expect((await rB({ requestedAt: START + 2_000 })).updatedAt).toBe(r1.updatedAt)
    const preBase = rB()
    await vi.waitFor(() => expect(bCalls).toBe(2))
    expect([await claim('req-1'), pCalls]).toEqual(['reset', 1])
    expect([(await rB()).session?.usedPercent, bCalls]).toEqual([0, 3])
    slowB.resolve(ok5(99))
    expect((await preBase).session?.usedPercent).toBe(99)
    expect((await rB()).session?.usedPercent).toBe(0)
    const preGrant = rA({ explicit: true })
    await vi.waitFor(() => expect(gCalls).toBe(1))
    expect(await claim('req-2')).toBe('reset')
    expect((await rA({ explicit: true })).claudeResetGrants?.grants[0]?.id).toBe('g2')
    expect(gCalls).toBe(2)
    slowG.resolve(gRes('g1'))
    await preGrant
    let [cancelled, getAfter] = [false, 0]
    http(async (_u, init) => {
      if (init?.method !== 'POST') {
        return ((getAfter += 1), ok5(88))
      }
      const res = mkR(400)
      const cancel = res.body!.cancel.bind(res.body)
      return ((res.body!.cancel = () => ((cancelled = true), cancel())), res)
    })
    expect([await claim('req-400'), cancelled, getAfter]).toEqual(['failed', true, 0])
    expect([(await rB()).session?.usedPercent, getAfter]).toEqual([0, 0])
    let netSent = 0
    setMainHttpClient({
      fetch: async (_u, i) => (
        H.recordClaudeHttpDenialSync(hk(), 'x', 'base', 429),
        i?.beforeSend?.(),
        (netSent += 1),
        Response.json({ result: 'reset' })
      ),
      proxySession: () => null
    })
    expect([await claim('req-race'), netSent]).toEqual(['rateLimited', 0])
    reset()
    cliSpy.mockClear()
    const urls: string[] = []
    let fail400 = false
    http(async (u) => {
      const s = String(u)
      urls.push(s)
      return s.includes('cedar_ember=1') ? gRes('g1') : fail400 ? mkR(400) : ok5(12)
    })
    const svc = new RateLimitService()
    svc.setProviderUsagePolicyResolver((p) => (p === 'claude' ? 'enabled' : 'disabled'))
    svc.setClaudeAuthPreparationResolver(async () => auth())
    const host = { runtime: 'host' as const, wslDistro: null }
    await svc.refreshClaudeForTarget(host, false)
    expect(urls.filter((u) => u.includes('cedar_ember=1')).length).toBe(0)
    expect(cliSpy.mock.calls.length).toBe(0)
    tick()
    await svc.refresh()
    expect(urls.filter((u) => u.includes('cedar_ember=1')).length).toBe(1)
    reset()
    urls.length = 0
    fail400 = true
    await svc.refreshClaudeForTarget(host, false)
    tick(11_000)
    fail400 = false
    await svc.refreshForClaudeAccountChange()
    expect(urls.length).toBe(1)
    await svc.refreshClaudeForTarget(host, true)
    expect(urls.filter((u) => !u.includes('cedar_ember=1')).length).toBe(2)
  })
})
