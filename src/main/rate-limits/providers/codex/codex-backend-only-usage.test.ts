import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn } = vi.hoisted(() => ({ httpFetch: vi.fn(), spawn: vi.fn() }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))

import { fetchCodexRateLimits } from './codex-fetcher'
import { requestCodexBackend } from './codex-app-server-spawn'
import { consumeCodexRateLimitResetCreditFromBackend } from './codex-reset-credit-client'

const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

function homeWithAuth(contents: string): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-backend-only-'))
  homes.push(home)
  writeFileSync(join(home, 'auth.json'), contents)
  return home
}

function chatgptAuth(expSeconds: number, lastRefresh?: string): string {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')
  return JSON.stringify({
    ...(lastRefresh ? { last_refresh: lastRefresh } : {}),
    tokens: { access_token: `e30.${payload}.sig`, account_id: 'acct' }
  })
}

const NOW_SECONDS = 1_800_000_000
const NOW_MS = NOW_SECONDS * 1000

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW_MS)
  spawn.mockReset()
  spawn.mockImplementation(() => {
    throw new Error('must not start codex app-server for an unselected account')
  })
  httpFetch.mockReset()
})

describe('Unselected System default Codex usage', () => {
  it.each([
    ['the token is fresh', chatgptAuth(NOW_SECONDS + 3600)],
    ['inside Codex proactive refresh window', chatgptAuth(NOW_SECONDS + 4 * 60)],
    [
      'past Codex 8-day scheduled refresh interval',
      chatgptAuth(NOW_SECONDS + 3600, new Date(NOW_MS - 8 * 24 * 3600 * 1000).toISOString())
    ]
  ])('reads usage over HTTP without starting app-server when %s', async (_, auth) => {
    httpFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } },
          credits: { has_credits: true, unlimited: false, balance: '23' },
          rate_limit_reset_credits: { available_count: 0 }
        })
      )
    )
    const result = await fetchCodexRateLimits({
      codexHomePath: homeWithAuth(auth),
      backendUsageOnly: true
    })
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(37)
    expect(result.extraUsage).toMatchObject({ balance: 23, unit: 'credits', enabled: true })
    expect(spawn).not.toHaveBeenCalled()
    expect(httpFetch).toHaveBeenCalledTimes(1)
    const headers = new Headers(httpFetch.mock.calls[0]?.[1]?.headers)
    expect(headers.get('user-agent')).toBe('Orca')
    expect(headers.get('originator')).toBe('orca')
  })

  it.each([
    ['an expired access token', chatgptAuth(NOW_SECONDS - 60), 0],
    ['a rejected access token inside refresh window', chatgptAuth(NOW_SECONDS + 4 * 60), 1]
  ])('waits for Codex to renew %s instead of reporting a sign-out', async (_, auth, requests) => {
    httpFetch.mockResolvedValue(new Response('', { status: 401 }))
    const result = await fetchCodexRateLimits({
      codexHomePath: homeWithAuth(auth),
      backendUsageOnly: true
    })
    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
    expect(httpFetch).toHaveBeenCalledTimes(requests)
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([
    ['an API-key login', JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test' })],
    [
      'a legacy API-key login with cached ChatGPT tokens',
      JSON.stringify({ ...JSON.parse(chatgptAuth(NOW_SECONDS + 3600)), OPENAI_API_KEY: 'sk-test' })
    ],
    ['an unparseable auth.json', '{not json']
  ])('reports %s as usage unavailable', async (_, auth) => {
    const result = await fetchCodexRateLimits({
      codexHomePath: homeWithAuth(auth),
      backendUsageOnly: true
    })
    expect(result.status).toBe('unavailable')
    expect(result.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(httpFetch).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})

it('refuses automatic redemption if consent changes before the HTTP request', async () => {
  const refusal = new Error('Automatic reset disabled')
  let allowed = true
  const beforeDispatch = vi.fn(() => {
    if (!allowed) {
      throw refusal
    }
  })
  const consuming = consumeCodexRateLimitResetCreditFromBackend(
    {
      codexHomePath: homeWithAuth(chatgptAuth(NOW_SECONDS + 3600)),
      idempotencyKey: 'one-reset',
      beforeDispatch
    },
    requestCodexBackend
  )
  allowed = false

  await expect(consuming).rejects.toBe(refusal)
  expect(beforeDispatch).toHaveBeenCalledTimes(1)
  expect(httpFetch).not.toHaveBeenCalled()
})

it('propagates the consent guard through transport preparation', async () => {
  const refusal = new Error('Automatic reset disabled after auth')
  let allowed = true
  const send = vi.fn()
  httpFetch.mockImplementation(async (_url, _init, beforeDispatch: () => void) => {
    await Promise.resolve()
    allowed = false
    beforeDispatch()
    return send()
  })

  await expect(
    consumeCodexRateLimitResetCreditFromBackend(
      {
        codexHomePath: homeWithAuth(chatgptAuth(NOW_SECONDS + 3600)),
        idempotencyKey: 'one-reset',
        beforeDispatch: () => {
          if (!allowed) {
            throw refusal
          }
        }
      },
      requestCodexBackend
    )
  ).rejects.toBe(refusal)
  expect(send).not.toHaveBeenCalled()
})
