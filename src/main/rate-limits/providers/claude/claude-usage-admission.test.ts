import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { setMainHttpClient } from '../../../network/http-client'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { claimClaudeResetGrant } from './claude-reset-grant-client'
import { clearClaudeUsageAdmissionForTests } from './claude-usage-admission'
import {
  getClaudeUsageHostDenialCount,
  setClaudeUsageAdmissionRandomForTests,
  type ClaudeUsageAdmissionOutcome
} from './claude-usage-holds'

const credState = vi.hoisted(() => ({ token: 'tok-a', hasRefreshableCredentials: true, reads: 0 }))
const cliVersionSpy = vi.hoisted(() => vi.fn(async () => '2.1.500'))

vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => {
    credState.reads += 1
    return {
      token: credState.token,
      hasRefreshableCredentials: credState.hasRefreshableCredentials,
      source: 'credentials-file'
    }
  },
  resolveClaudeOAuthCredentialReadOptions: (auth?: { configDir: string }) =>
    auth ? { credentialsFileConfigDir: auth.configDir } : undefined
}))
vi.mock('../../../codex-cli/command', () => ({
  resolveClaudeCommandAsync: async () => '/usr/local/bin/claude'
}))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: () => cliVersionSpy()
}))

const START = Date.parse('2026-12-10T12:00:00Z')
const FUTURE = '2026-12-12T00:00:00Z'
const PAST = '2026-12-09T00:00:00Z'
let dir: string

const authFor = (configDir = dir, runtime: 'host' | 'wsl' = 'host') => ({
  configDir,
  runtime,
  envPatch: { CLAUDE_CONFIG_DIR: configDir },
  provenance: 'profile:acct-1',
  readingAccount: { accountId: 'acct-1', runtime, wslDistro: runtime === 'wsl' ? 'Ubuntu' : null }
})
const readBase = (extra: Parameters<typeof fetchActiveClaudeRateLimits>[0] = {}) =>
  fetchActiveClaudeRateLimits({ authPreparation: authFor(), includeResetGrants: false, ...extra })
const claim = (requestId: string) =>
  claimClaudeResetGrant({
    token: credState.token,
    organizationUuid: 'org-1',
    grantId: 'g1',
    requestId,
    account: { configDir: dir }
  })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  for (const k of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(k, '')
  }
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-adm-'))
  Object.assign(credState, { token: 'tok-a', hasRefreshableCredentials: true, reads: 0 })
  cliVersionSpy.mockClear()
  clearClaudeUsageAdmissionForTests()
  setClaudeUsageAdmissionRandomForTests(() => 0)
})

afterEach(() => {
  clearClaudeUsageAdmissionForTests()
  setMainHttpClient(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('claude usage host admission', () => {
  it('coalesces flights with independent aborts and lets active enrich a chat-led base', async () => {
    const baseGate = Promise.withResolvers<Response>()
    const grantGate = Promise.withResolvers<Response>()
    let baseCalls = 0
    let grantCalls = 0
    let transportAborted = false
    setMainHttpClient({
      fetch: (input, init) => {
        if (String(input).includes('cedar_ember=1')) {
          grantCalls += 1
          return grantGate.promise
        }
        baseCalls += 1
        init?.signal?.addEventListener('abort', () => void (transportAborted = true))
        return baseGate.promise
      },
      proxySession: () => null
    })

    const acLeader = new AbortController()
    const leader = readBase({ explicit: true, signal: acLeader.signal })
    const chat = readBase({ authPreparation: authFor(`${dir}/`), explicit: true })
    const active = fetchActiveClaudeRateLimits({ authPreparation: authFor() })
    await Promise.resolve()
    acLeader.abort()
    expect((await leader).error).toBe('Rate-limit fetch aborted')
    expect(transportAborted).toBe(false)

    baseGate.resolve(Response.json({ five_hour: { utilization: 92, resets_at: FUTURE } }))
    expect((await chat).status).toBe('ok')
    expect(baseCalls).toBe(1)
    await vi.waitFor(() => expect(grantCalls).toBe(1))

    grantGate.resolve(
      Response.json({
        cedar_ember: {
          eligible: true,
          exhausted: ['five_hour'],
          grants: [
            { id: 'g1', resets_left: 1, ends_at: FUTURE, usable_now: true, clears: ['five_hour'] }
          ]
        }
      })
    )
    expect((await active).claudeResetGrants?.grants[0]?.id).toBe('g1')

    vi.setSystemTime(Date.now() + 15_000)
    const started = Promise.withResolvers<void>()
    const hung = Promise.withResolvers<Response>()
    setMainHttpClient({
      fetch: (_u, init) => {
        init?.signal?.addEventListener('abort', () => void (transportAborted = true))
        started.resolve()
        return hung.promise
      },
      proxySession: () => null
    })
    const acOnly = new AbortController()
    const only = readBase({ signal: acOnly.signal })
    await started.promise
    acOnly.abort()
    expect((await only).error).toBe('Rate-limit fetch aborted')
    expect(transportAborted).toBe(true)
  })

  it('enforces 429 floors, jitter bounds, 24h clamp, pre-cred skip, rotation hold, and success decay', async () => {
    const outcomes: ClaudeUsageAdmissionOutcome[] = []
    let nextResp: () => Response = () => new Response('limit', { status: 429 })
    let fetches = 0
    setMainHttpClient({
      fetch: async () => ((fetches += 1), nextResp()),
      proxySession: () => null
    })

    setClaudeUsageAdmissionRandomForTests(() => 1)
    const s1 = await readBase({ onAdmissionOutcome: (o) => outcomes.push(o) })
    expect(s1.usageMetadata?.retryAtMs).toBe(START + 6 * 60_000)
    expect(outcomes.at(-1)).toBe('fresh-http-denial')
    expect(getClaudeUsageHostDenialCount()).toBe(1)

    const credsBefore = credState.reads
    credState.token = 'tok-rotated'
    const held = await readBase({ explicit: true, onAdmissionOutcome: (o) => outcomes.push(o) })
    expect(fetches).toBe(1)
    expect(credState.reads).toBe(credsBefore)
    expect(held.usageMetadata?.retryAtMs).toBe(s1.usageMetadata?.retryAtMs)
    expect(outcomes.at(-1)).toBe('cached-429-hold')
    expect(getClaudeUsageHostDenialCount()).toBe(1)

    setClaudeUsageAdmissionRandomForTests(() => 0)
    let t = START + 6 * 60_000 + 1
    for (const [header, delay] of [
      ['0', 15 * 60_000],
      ['not-a-date', 30 * 60_000],
      ['200000', 24 * 60 * 60_000]
    ] as const) {
      vi.setSystemTime(t)
      nextResp = () => new Response('limit', { status: 429, headers: { 'Retry-After': header } })
      expect((await readBase()).usageMetadata?.retryAtMs).toBe(t + delay)
      t += delay + 1
    }

    vi.setSystemTime(t)
    nextResp = () => Response.json({ five_hour: { utilization: 20 } })
    expect((await readBase()).status).toBe('ok')
    expect((await readBase()).status).toBe('ok') // cache hit does not decay strike
    vi.setSystemTime(t + 11_000)
    nextResp = () => new Response('limit', { status: 429 })
    expect((await readBase()).usageMetadata?.retryAtMs).toBe(t + 11_000 + 60 * 60_000)
  })

  it('holds 401/403 across A->B->A, records sync hold on abort-during-body, and gates 400 by endpoint', async () => {
    let fetches = 0
    const bodyGate = Promise.withResolvers<void>()
    setMainHttpClient({
      fetch: async () => {
        fetches += 1
        if (fetches === 1) {
          const res = new Response('{"error":{"message":"Token revoked"}}', { status: 401 })
          const origJson = res.json.bind(res)
          res.json = async () => (await bodyGate.promise, origJson())
          return res
        }
        return Response.json({ five_hour: { utilization: 15 } })
      },
      proxySession: () => null
    })

    const ac = new AbortController()
    const first = readBase({ signal: ac.signal })
    await vi.waitFor(() => expect(fetches).toBe(1))
    ac.abort()
    expect((await first).error).toBe('Rate-limit fetch aborted')
    expect((await readBase({ explicit: true })).status).toBe('error')
    expect(fetches).toBe(1)

    bodyGate.resolve()
    await vi.waitFor(async () => {
      expect((await readBase({ explicit: true })).usageMetadata?.failureKind).toBe(
        'missing-credentials'
      )
    })

    credState.token = 'tok-b'
    expect((await readBase()).status).toBe('ok')
    expect(fetches).toBe(2)
    credState.token = 'tok-a'
    expect((await readBase()).status).toBe('error')
    expect(fetches).toBe(2)

    clearClaudeUsageAdmissionForTests()
    fetches = 0
    credState.token = 'tok-400'
    setMainHttpClient({
      fetch: async () =>
        (fetches += 1) === 1
          ? new Response('{"error":{"message":"bad"}}', { status: 400 })
          : Response.json({ five_hour: { utilization: 33 } }),
      proxySession: () => null
    })
    expect((await readBase()).usageMetadata?.failureKind).toBe('usage-unavailable')
    expect((await readBase()).status).toBe('error')
    expect((await readBase({ explicit: true })).status).toBe('error')
    expect(fetches).toBe(1)
    vi.setSystemTime(Date.now() + 10_000)
    expect((await readBase()).status).toBe('error')
    expect(fetches).toBe(1)
    expect((await readBase({ explicit: true })).status).toBe('ok')
    expect(fetches).toBe(2)
  })

  it('reuses 10s cache via requestedAt, fences late pre-claim reads with cacheEpoch, and honors POST holds', async () => {
    let baseCalls = 0
    let postCalls = 0
    const slowPreClaim = Promise.withResolvers<Response>()
    setMainHttpClient({
      fetch: (_input, init) => {
        if (init?.method === 'POST') {
          postCalls += 1
          return Promise.resolve(Response.json({ result: 'reset', resets_left: 1 }))
        }
        baseCalls += 1
        if (baseCalls === 2) {
          return slowPreClaim.promise
        }
        return Promise.resolve(
          Response.json({ five_hour: { utilization: baseCalls === 1 ? 42 : 0 } })
        )
      },
      proxySession: () => null
    })

    const r1 = await readBase()
    vi.setSystemTime(START + 20_000)
    const r2 = await readBase({ requestedAt: START + 2_000 })
    expect(baseCalls).toBe(1)
    expect(r2.updatedAt).toBe(r1.updatedAt)

    const preClaim = readBase()
    await vi.waitFor(() => expect(baseCalls).toBe(2))
    expect(await claim('req-1')).toBe('reset')
    expect(postCalls).toBe(1)
    slowPreClaim.resolve(Response.json({ five_hour: { utilization: 100 } }))
    await preClaim
    const postClaim = await readBase()
    expect(baseCalls).toBe(3)
    expect(postClaim.session?.usedPercent).toBe(0)

    setMainHttpClient({
      fetch: async () => new Response('bad post', { status: 400 }),
      proxySession: () => null
    })
    expect(await claim('req-400')).toBe('failed')
    expect((await readBase()).status).toBe('ok')
    expect(baseCalls).toBe(3)

    setMainHttpClient({
      fetch: async () => new Response('limit', { status: 429, headers: { 'Retry-After': '600' } }),
      proxySession: () => null
    })
    expect(await claim('req-429')).toBe('rateLimited')
    cliVersionSpy.mockClear()
    expect(await claim('req-429-held')).toBe('rateLimited')
    expect(cliVersionSpy).not.toHaveBeenCalled()
  })

  it('gates automatic reset grants to >=90% or valid prior evidence while allowing explicit active refresh', async () => {
    const urls: string[] = []
    let pct = 89
    let resetsAt = FUTURE
    setMainHttpClient({
      fetch: async (input) => {
        const url = String(input)
        urls.push(url)
        if (url.includes('cedar_ember=1')) {
          return Response.json({
            cedar_ember: {
              eligible: true,
              at_limit: true,
              exhausted: ['seven_day'],
              grants: [
                {
                  id: 'g1',
                  resets_left: 1,
                  ends_at: FUTURE,
                  usable_now: true,
                  clears: ['seven_day']
                }
              ]
            }
          })
        }
        return Response.json({ seven_day: { utilization: pct, resets_at: resetsAt } })
      },
      proxySession: () => null
    })

    await fetchActiveClaudeRateLimits({ authPreparation: authFor() })
    expect(urls).toEqual(['https://api.anthropic.com/api/oauth/usage'])
    expect(cliVersionSpy).not.toHaveBeenCalled()

    const explicitActive = await fetchActiveClaudeRateLimits({
      authPreparation: authFor(),
      explicit: true
    })
    expect(explicitActive.claudeResetGrants?.grants[0]?.id).toBe('g1')
    expect(cliVersionSpy).toHaveBeenCalledTimes(1)

    vi.setSystemTime(START + 11_000)
    urls.length = 0
    const withEvidence = await fetchActiveClaudeRateLimits({
      authPreparation: authFor(),
      previousReading: explicitActive
    })
    expect(urls.some((u) => u.includes('cedar_ember=1'))).toBe(true)
    expect(withEvidence.claudeResetGrants?.grants[0]?.id).toBe('g1')

    vi.setSystemTime(START + 22_000)
    urls.length = 0
    pct = 10
    await fetchActiveClaudeRateLimits({ authPreparation: authFor(), previousReading: withEvidence })
    expect(urls.some((u) => u.includes('cedar_ember=1'))).toBe(false)

    vi.setSystemTime(START + 33_000)
    urls.length = 0
    pct = 95
    resetsAt = PAST
    await fetchActiveClaudeRateLimits({ authPreparation: authFor() })
    expect(urls.some((u) => u.includes('cedar_ember=1'))).toBe(false)
  })
})
