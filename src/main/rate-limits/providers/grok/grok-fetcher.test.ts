import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatRateLimitUserFacingError } from '../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { fetchGrokRateLimits } from './grok-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))

let grokHome: string
const originalGrokHome = process.env.GROK_HOME

function writeAuth(entries: Record<string, unknown>): void {
  writeFileSync(join(grokHome, 'auth.json'), JSON.stringify(entries))
}

const NOW = Date.UTC(2026, 11, 1, 12)
const expiry = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString()
const cursorSession = {
  key: 'cursor-token',
  oidc_issuer: 'https://cursor.com',
  expires_at: expiry(86_400_000)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  grokHome = mkdtempSync(join(tmpdir(), 'orca-grok-auth-'))
  process.env.GROK_HOME = grokHome
  fetchMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(grokHome, { recursive: true, force: true })
  if (originalGrokHome === undefined) {
    delete process.env.GROK_HOME
  } else {
    process.env.GROK_HOME = originalGrokHome
  }
})

it('reports a Cursor-only sign-in as unsupported without calling billing', async () => {
  writeAuth({ 'cursor::session': cursorSession })

  const result = await fetchGrokRateLimits()

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('unavailable')
  expect(result.usageMetadata?.unsupportedUsage).toBe(true)
  expect(formatRateLimitUserFacingError(result.error, (key) => key)).toBe(
    'auto.lib.rateLimits.errors.grokBuild2UsageUnsupported'
  )
})

it('does not mark missing Grok auth as unsupported usage', async () => {
  const result = await fetchGrokRateLimits()

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('unavailable')
  expect(result.usageMetadata?.unsupportedUsage).toBeUndefined()
})

it('reads a fresh alternate issuer listed after the Cursor session', async () => {
  writeAuth({
    'cursor::session': cursorSession,
    'https://sso.example.test::client': { key: 'sso-token', expires_at: expiry(86_400_000) }
  })
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ creditUsagePercent: 25 }), { status: 200 })
  )

  const result = await fetchGrokRateLimits()

  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sso-token')
  expect(result.weekly?.usedPercent).toBe(25)
})

it('keeps the expired-sign-in guidance when an xAI entry sits beside the Cursor session', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'xai-token', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })

  const result = await fetchGrokRateLimits()

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('error')
  expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
})
