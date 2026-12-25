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
const dg = (t: string) => H.hashClaudeUsageToken(t)
const isG = (u: unknown) => String(u).includes('cedar_ember=1')
const tick = (ms = 15_000) => vi.setSystemTime(Date.now() + ms)
const pwr = <T = Response>() => Promise.withResolvers<T>()
const flush = () => new Promise<void>((r) => setImmediate(r))
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const setRand = H.setClaudeUsageAdmissionRandomForTests
const reset = () => void (A.clearClaudeUsageAdmissionForTests(), setRand(() => 0))
const auth = (d = dir, rt: 'host' | 'wsl' = 'host', wd: string | null = null) => ({
  configDir: d,
  runtime: rt,
  ...(rt === 'wsl' ? { wslDistro: wd ?? 'Ubuntu' } : {}),
  envPatch: { CLAUDE_CONFIG_DIR: d },
  provenance: 'profile:acct-1',
  readingAccount: { accountId: 'acct-1', runtime: rt, wslDistro: wd }
})
type Opts = Parameters<typeof fetchActiveClaudeRateLimits>[0]
type ClOpt = Partial<Parameters<typeof claimClaudeResetGrant>[0]>
const rA = (o: Opts = {}) => fetchActiveClaudeRateLimits({ authPreparation: auth(), ...o })
const rB = (o: Opts = {}) => rA({ includeResetGrants: false, ...o })
const at = (d: string, o: Opts = {}) => rB({ authPreparation: auth(d), ...o })
const http = (f: MainHttpClient['fetch'], p?: MainHttpClient['fetchThroughProxy']) => {
  const fetch: MainHttpClient['fetch'] = async (u, i) => (i?.beforeSend?.(), f(u, i))
  setMainHttpClient({ fetch, proxySession: () => null, ...(p && { fetchThroughProxy: p }) })
}
const ok5 = (u: number) => Response.json({ five_hour: { utilization: u, resets_at: FUTURE } })
const mkR = (s: number, b = 'x', ra?: string) =>
  new Response(b, { status: s, headers: ra ? { 'Retry-After': ra } : undefined })
const gRes = (id = 'g1') => {
  const g = { id, resets_left: 1, ends_at: FUTURE, usable_now: true, clears: ['five_hour'] }
  return Response.json({ cedar_ember: { eligible: true, exhausted: ['five_hour'], grants: [g] } })
}
const claim = (requestId: string, extra: ClOpt = {}) => {
  const base = { token: cred.token, organizationUuid: 'o1', grantId: 'g1', requestId }
  return claimClaudeResetGrant({ ...base, account: { configDir: dir }, ...extra })
}
const seed = (n: number, f: (i: number) => [string, string]) =>
  Array.from({ length: n }, (_, i) => H.recordClaudeHttpDenialSync(...f(i), 'base', 401))
const d400 = (k: string, t: string, ep: 'base' | 'grant' = 'base') =>
  H.recordClaudeHttpDenialSync(k, dg(t), ep, 400)
const holdSt = (t: string, ep: 'base' | 'grant' = 'base', k = hk()) =>
  H.checkClaudeEndpointHold(k, dg(t), ep, true)?.error.status
const r429 = (k = hk()) => H.recordClaudeHttpDenialSync(k, 'x', 'base', 429)
const [session, weekly, updatedAt, error] = [null, null, 0, null]
const okB = { provider: 'claude', session, weekly, updatedAt, error, status: 'ok' } as const
const okR =
  <V>(v: V, g: () => Promise<Response>) =>
  async (_s: AbortSignal, h: A.ClaudeDispatchHooks) => {
    const r = await g()
    return (r.ok || h.onHttpErrorResponse(r), { kind: 'ok' as const, value: v, cacheable: r.ok })
  }
const runAdm = (ep: 'base' | 'grant', t: string, g: () => Promise<Response>) =>
  ep === 'grant'
    ? A.admitClaudeRead({ ep, k: hk(), d: dg(t), exp: true, run: okR(null, g) })
    : A.admitClaudeRead({ ep, k: hk(), d: dg(t), exp: true, run: okR(okB, g) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  PROXY_ENVIRONMENT_KEYS.forEach((k) => vi.stubEnv(k, ''))
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-adm-'))
  void (Object.assign(cred, { token: 'tok-a', reads: 0, fn: null }), cliSpy.mockClear(), reset())
})
afterEach(() => {
  void (A.clearClaudeUsageAdmissionForTests(), setMainHttpClient(null), vi.useRealTimers())
  void (vi.restoreAllMocks(), vi.unstubAllEnvs(), rmSync(dir, { recursive: true, force: true }))
})

describe('claude usage host admission', () => {
  it('coalesces, reenters, fences A->B->A, bounds creds & unsettled HTTP flights', async () => {
    const [bS, bG, gG] = [pwr<void>(), pwr(), pwr()]
    let [bC, gC, ab] = [0, 0, false]
    const onAb = (s?: AbortSignal | null) => s?.addEventListener('abort', () => void (ab = true))
    const onB = (s?: AbortSignal | null) => ((bC += 1), onAb(s), bS.resolve(), bG.promise)
    http((u, i) => (isG(u) ? ((gC += 1), gG.promise) : onB(i?.signal)))
    const acL = new AbortController()
    const [l, ch, act] = [rB({ explicit: true, signal: acL.signal }), at(`${dir}/`), rA()]
    await Promise.all([bS.promise, flush()])
    eq([(acL.abort(), (await l).error), ab], ['Rate-limit fetch aborted', false])
    eq([(bG.resolve(ok5(92)), (await ch).status), bC], ['ok', 1])
    await vi.waitFor(() => eq(gC, 1))
    eq((await (gG.resolve(gRes()), act)).claudeResetGrants?.grants[0]?.id, 'g1')
    const [hS, hung, ac1] = [pwr<void>(), pwr(), new AbortController()]
    let gets = 0
    http(async (_u, i) =>
      (gets += 1) !== 1 ? ok5(22) : (onAb(i?.signal), hS.resolve(), hung.promise)
    )
    const only = (tick(), rB({ signal: ac1.signal }))
    await hS.promise
    const [o1, o2] = [(ac1.abort(), await only), await rB()]
    eq([o1.error, ab, o2.session?.usedPercent, gets], ['Rate-limit fetch aborted', true, 22, 2])
    await (hung.resolve(ok5(99)), flush())
    eq((await rB()).session?.usedPercent, 22)
    reset()
    const hc: ReturnType<typeof pwr<unknown>>[] = []
    cred.fn = () => (hc.push(pwr<unknown>()), hc.at(-1)!.promise)
    const acs = Array.from({ length: 16 }, () => new AbortController())
    const cPs = acs.map((ac, i) => at(`/tmp/k-${i}`, { signal: ac.signal }))
    await flush()
    await (acs.forEach((ac) => ac.abort()), Promise.all(cPs))
    eq([(await rB()).usageMetadata?.failureKind, hc.length], ['keychain-unavailable', 8])
    await ((cred.fn = null), hc[0].resolve(null), flush())
    eq((await rB()).status, 'ok')
    void (hc.slice(1).forEach((p) => p.resolve(null)), reset())
    const [gates, pending]: [PromiseWithResolvers<Response>[], Promise<unknown>[]] = [[], []]
    let [postCalls, gw]: [number, (() => void) | null] = [0, null]
    const nextG = () => (gates.push(pwr()), gw?.(), (gw = null), gates.at(-1)!.promise)
    http((_u, i) => (i?.method === 'POST' ? ((postCalls += 1), Promise.resolve(ok5(1))) : nextG()))
    for (let i = 0; i < 130; i += 1) {
      const wait = i < 128 ? new Promise<void>((r) => (gw = r)) : flush()
      await (pending.push(at(`/tmp/rf-${i % 3}`)), wait)
      A.invalidateClaudeUsageCacheForReset(hk(`/tmp/rf-${i % 3}`))
    }
    eq([await claim('req-129'), gates.length, postCalls], ['failed', 128, 0])
    await (gates.forEach((g) => g.resolve(ok5(5))), Promise.all(pending))
  })

  it('enforces 429 floors, sanitizes 429/403, skips proxy backoff on holds', async () => {
    let [fetches, nextR] = [0, () => mkR(429, '{"error":{"message":"Bearer SECRET_429"}}')]
    http(async () => ((fetches += 1), nextR()))
    const s1 = (setRand(() => 1), await rB())
    eq([s1.usageMetadata?.retryAtMs, s1.error], [START + 360_000, H.CLAUDE_USAGE_MSG.r])
    const [c0] = [cred.reads, (cred.token = 'tok-rotated')]
    eq([(await rB({ explicit: true })).error, fetches, cred.reads], [H.CLAUDE_USAGE_MSG.r, 1, c0])
    let t = (setRand(() => 0), START + 360_001)
    for (const s of ['0:900000', 'bad:1800000', '200000:86400000']) {
      const [hdr, d] = [s.split(':')[0], Number(s.split(':')[1])]
      void (vi.setSystemTime(t), (nextR = () => mkR(429, 'limit', hdr)))
      eq((await rB()).usageMetadata?.retryAtMs, t + d)
      t += d + 1
    }
    void (vi.setSystemTime(t), (nextR = () => ok5(20)))
    eq([(await rB()).status, (await rB()).status], ['ok', 'ok'])
    void (vi.setSystemTime(t + 11_000), (nextR = () => mkR(429)))
    eq((await rB()).usageMetadata?.retryAtMs, t + 3_611_000)
    void (reset(), vi.setSystemTime(START))
    http(async () => mkR(403, '{"error":{"message":"missing user:profile SECRET_403"}}'))
    const r403 = await rB()
    eq([r403.usageMetadata?.failureKind, r403.error], ['missing-scope', H.CLAUDE_USAGE_MSG.s])
    void (reset(), http(async (u) => (isG(u) ? mkR(429) : ok5(95))))
    const actR = await rA({ explicit: true })
    eq([actR.status, actR.usageMetadata?.retryAtMs], ['ok', START + 300_000])
    reset()
    const [dA, dB] = [join(dir, 'pa'), join(dir, 'pb')]
    const cfg = JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:7899' } })
    for (const d of [dA, dB]) {
      void (mkdirSync(d, { recursive: true }), writeFileSync(join(d, 'settings.json'), cfg))
    }
    let pCalls = 0
    const pF: MainHttpClient['fetchThroughProxy'] = async (_p, _u, i) => (
      (pCalls += 1) === 1 && r429(hk(dA)),
      i?.beforeSend?.(),
      ok5(15)
    )
    http(async () => ok5(10), pF)
    const [pA, pB] = [await at(dA), await at(dB)]
    eq([pA.usageMetadata?.failureKind, pB.status, pCalls], ['rate-limited', 'ok', 2])
  })

  it('reserves capacity atomically, promotes 400->401 in place, keeps cache hits', async () => {
    let n = 0
    http(async () => ((n += 1) === 1 ? mkR(401, '{"error":{"message":"revoked ZZZ"}}') : ok5(15)))
    const r = await rB()
    eq([r.usageMetadata?.failureKind, !r.error?.includes('ZZZ')], ['missing-credentials', true])
    const okB = (await ((cred.token = 'tok-b'), rB())).status
    eq([okB, ((cred.token = 'tok-a'), (await rB()).status), n], ['ok', 'error', 2])
    const [h0, hR] = [hk('/tmp/h-0'), hk('/tmp/h-r')]
    void (reset(), seed(63, (i) => [h0, `d-${i}`]), d400(h0, 'tok-p'), tick(11_000))
    let promo = 0
    void ((cred.token = 'tok-p'), http(async () => ((promo += 1), mkR(401))))
    const at0 = () => at('/tmp/h-0', { explicit: true })
    eq([(await at0()).status, (await at0()).status, promo], ['error', 'error', 1])
    const race = async (a: () => Promise<unknown>, b: () => ReturnType<typeof rB>, st: number) => {
      const [s, g] = [pwr<void>(), pwr()]
      let c = 0
      http(() => ((c += 1), s.resolve(), g.promise))
      const p = a()
      await s.promise
      eq([(await b()).usageMetadata?.failureKind, c], ['usage-unavailable', 1])
      await (g.resolve(mkR(st)), p)
    }
    void (reset(), seed(63, (i) => [hR, `d-${i}`]))
    const a1 = () => ((cred.token = 't1'), at('/tmp/h-r'))
    const a2 = () => ((cred.token = 't2'), at('/tmp/h-r'))
    await race(a1, a2, 401)
    eq(holdSt('t1', 'base', hR), 401)
    let calls = 0
    void (reset(), http(async () => ((calls += 1), ok5(42))))
    eq((await at('/tmp/ok')).session?.usedPercent, 42)
    seed(2047, (i) => [hk(`/tmp/c-${i}`), 'd1'])
    const [b1, b2] = [() => at('/tmp/c-a'), () => at('/tmp/c-b')]
    await race(b1, b2, 429)
    const hit = (await at('/tmp/ok')).session?.usedPercent
    eq([Boolean(H.checkClaudeRateLimitHold(hk('/tmp/c-a'))), hit, calls], [true, 42, 1])
    void (reset(), seed(62, (i) => [hk(), `b4-${i}`]), d400(hk(), 'tok-a'), d400(hk(), 'tok-b'))
    const [bS, bG, pS, pG] = (tick(20_000), [pwr<void>(), pwr(), pwr<void>(), pwr()])
    let bN = 0
    const b4B = () => ((bN += 1) === 1 ? (bS.resolve(), bG.promise) : mkR(401))
    const b4R = () => (cred.token === 'tok-b' ? b4B() : cred.token === 'tok-c' ? mkR(401) : ok5(12))
    http(async (_u, i) => (i?.method === 'POST' ? (pS.resolve(), pG.promise) : b4R()))
    const oldB = ((cred.token = 'tok-b'), rB({ explicit: true }))
    await bS.promise
    const postP = ((cred.token = 'tok-a'), claim('req-b400'))
    await pS.promise
    const rEx = () => rB({ explicit: true })
    eq((await rEx()).status, 'ok')
    eq((await ((cred.token = 'tok-c'), rB())).usageMetadata?.failureKind, 'usage-unavailable')
    eq((await ((cred.token = 'tok-b'), rEx())).status, 'error')
    await (bG.resolve(mkR(400)), oldB)
    void (pG.resolve(mkR(401)), (cred.token = 'tok-a'))
    eq([await postP, holdSt('tok-a'), (await rEx()).status], ['authError', 401, 'error'])
    const ok1 = async () => ok5(1)
    for (const ep of ['base', 'grant'] as const) {
      void (reset(), seed(61, (i) => [hk(), `l-${i}`]))
      const [gP, gX, gC] = (['x', 'y', 'z'].map((t) => d400(hk(), t, ep)), [pwr(), pwr(), pwr()])
      const [sP, sX, sC] = (tick(20_000), [pwr<void>(), pwr<void>(), pwr<void>()])
      http(() => (sP.resolve(), gP.promise))
      const pX = claim('req-l400', { token: 'x' })
      await sP.promise
      const xOld = runAdm(ep, 'x', () => (sX.resolve(), gX.promise))
      await sX.promise
      await (gP.resolve(mkR(401)), pX)
      await runAdm(ep, 'y', ok1)
      const cP = runAdm(ep, 'c', () => (sC.resolve(), gC.promise))
      await sC.promise
      await (gX.resolve(mkR(400)), xOld)
      await (gC.resolve(mkR(401)), cP)
      eq([holdSt('c', ep), (await runAdm(ep, 'z', ok1), holdSt('c', ep))], [401, 401])
    }
    let ab = 0
    const th = () => ((ab += 1) === 2 ? Boolean(JSON.parse('{')) : false)
    void (reset(), seed(63, (i) => [hk(), `s-${i}`]), cliSpy.mockRejectedValueOnce(new Error('ua')))
    http(async () => ok5(11))
    const [u1, u2] = [await claim('req-ua'), await claim('req-th', { shouldAbortBeforeSend: th })]
    eq([u1, u2, (await rB()).status], ['failed', 'failed', 'ok'])
    const wslA = hk('\\\\wsl.localhost\\Ubuntu\\home\\Me\\.claude')
    eq([hk('/x') === hk('/x/./'), hk('/x') === hk('/x ')], [true, false])
    eq(wslA, hk('\\\\wsl.localhost\\ubuntu\\home\\Me\\.claude'))
    expect(wslA).not.toBe(hk('\\\\wsl.localhost\\ubuntu\\home\\me\\.claude'))
  })

  it('replaces the oldest rejected token at the per-home cap instead of refusing a new login', async () => {
    let sent = 0
    http(async () => ((sent += 1), mkR(401)))
    for (let i = 0; i < 64; i += 1) {
      cred.token = `old-${i}`
      await rB()
      tick(1_000)
    }
    http(async () => ((sent += 1), ok5(33)))
    cred.token = 'rotated'
    const fresh = await rB()
    eq([fresh.status, fresh.session?.usedPercent, sent], ['ok', 33, 65])
    eq([holdSt('old-0'), holdSt('old-1'), holdSt('old-63')], [undefined, 401, 401])
  })

  it('unlinks pending GETs on reset, restores POSTs, scopes explicit intent', async () => {
    let [bC, gC, pC] = [0, 0, 0]
    const [b2S, slowB, slowG] = [pwr<void>(), pwr(), pwr()]
    const resetOk = () => Response.json({ result: 'reset', resets_left: 1 })
    const gR = () => ((gC += 1) === 1 ? slowG.promise : gRes('g2'))
    const bR = () => ((bC += 1) === 2 ? (b2S.resolve(), slowB.promise) : ok5(bC === 1 ? 95 : 0))
    http(async (u, i) => (i?.method === 'POST' ? ((pC += 1), resetOk()) : isG(u) ? gR() : bR()))
    await rB()
    const preB = (tick(), rB())
    await b2S.promise
    eq([await claim('req-1'), pC, (await rB()).session?.usedPercent, bC], ['reset', 1, 0, 3])
    eq((await (slowB.resolve(ok5(99)), preB)).session?.usedPercent, 99)
    const preG = rA({ explicit: true })
    await vi.waitFor(() => eq(gC, 1))
    const [c2, rG] = [await claim('req-2'), await rA({ explicit: true })]
    eq([c2, rG.claudeResetGrants?.grants[0]?.id], ['reset', 'g2'])
    await (slowG.resolve(gRes('g1')), preG)
    let netSent = 0
    setMainHttpClient({
      fetch: async (_u, i) => (r429(), i?.beforeSend?.(), (netSent += 1), resetOk()),
      proxySession: () => null
    })
    eq([await claim('req-race'), netSent], ['rateLimited', 0])
    void (reset(), cliSpy.mockClear())
    const urls: string[] = []
    let fail400 = false
    http(async (u) => (urls.push(String(u)), isG(u) ? gRes('g1') : fail400 ? mkR(400) : ok5(12)))
    const svc = new RateLimitService()
    const pol = (en: string[]) =>
      svc.setProviderUsagePolicyResolver((p) => (en.includes(p) ? 'enabled' : 'disabled'))
    const resAuth = async (t?: { runtime?: 'host' | 'wsl'; wslDistro?: string | null }) =>
      t?.runtime === 'wsl' ? auth('/tmp/wsl', 'wsl', t.wslDistro ?? null) : auth()
    void (pol(['claude']), svc.setClaudeAuthPreparationResolver(resAuth))
    const host = { runtime: 'host' as const, wslDistro: null }
    const wsl = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const nG = () => urls.filter(isG).length
    const refT = svc.refreshClaudeForTarget.bind(svc)
    await svc.refresh()
    eq([nG(), cliSpy.mock.calls.length, (await (tick(), svc.refresh([])), nG())], [0, 0, 1])
    void (reset(), (urls.length = 0), (fail400 = true))
    await refT(host, false)
    await (tick(11_000), (fail400 = false), svc.refresh())
    eq(urls.length, 1)
    const blk = pwr<void>()
    pol(['claude', 'codex'])
    svc.setCodexHomePathResolver(async () => (await blk.promise, { kind: 'skip' }))
    const pC1 = svc.refreshCodexForTarget(host, false)
    await flush()
    const [wP, fP, hP] = [refT(wsl, true), svc.refresh(['claude']), refT(host, false)]
    await (blk.resolve(), Promise.all([pC1, wP, fP, hP]))
    eq([urls.length, nG(), (await svc.refresh([]), urls.length - nG()), nG()], [1, 0, 2, 1])
  })
})
