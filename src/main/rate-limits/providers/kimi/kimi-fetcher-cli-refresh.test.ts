import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KimiHomeResolution } from '../../../kimi/kimi-runtime-home'
import { fetchKimiRateLimits } from './kimi-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())
const probeMock = vi.hoisted(() => vi.fn())

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))
vi.mock('./kimi-cli-usage-probe', () => ({ refreshKimiOAuthViaCli: probeMock }))

let kimiHome: string
let home: KimiHomeResolution
const credsPath = (): string => join(kimiHome, 'credentials', 'kimi-code.json')
const nowSec = (): number => Math.floor(Date.now() / 1000)

function writeCreds(access_token: string, expires_at: number): void {
  writeFileSync(credsPath(), JSON.stringify({ access_token, expires_at }))
}

const usageBody = { usage: { limit: '100', used: '10', remaining: '90' } }
const okResponse = (): Response => new Response(JSON.stringify(usageBody), { status: 200 })

beforeEach(() => {
  kimiHome = mkdtempSync(join(tmpdir(), 'orca-kimi-cli-refresh-'))
  mkdirSync(join(kimiHome, 'credentials'))
  home = { runtime: 'host', wslDistro: null, path: kimiHome }
  for (const name of ['KIMI_CODE_BASE_URL', 'KIMI_CODE_OAUTH_HOST', 'KIMI_OAUTH_HOST']) {
    vi.stubEnv(name, undefined)
  }
  fetchMock.mockReset()
  probeMock.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(kimiHome, { recursive: true, force: true })
})

describe('fetchKimiRateLimits CLI-delegated refresh', () => {
  it('expired token: probe, re-read rotated credentials, then ok', async () => {
    writeCreds('fake-old', 1)
    probeMock.mockImplementation(async () => {
      writeCreds('fake-rotated', nowSec() + 900)
      return { ok: true }
    })
    fetchMock.mockImplementation(async () => okResponse())
    const result = await fetchKimiRateLimits({ home })
    expect(probeMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer fake-rotated')
    expect(result.status).toBe('ok')
  })

  it('falls back to delegated-refresh-required when the kimi binary is missing', async () => {
    writeCreds('fake-old', 1)
    probeMock.mockResolvedValue({ ok: false, reason: 'binary-missing' })
    const result = await fetchKimiRateLimits({ home })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
  })

  it('falls back when the probe succeeds but the file is still expired', async () => {
    writeCreds('fake-old', 1)
    probeMock.mockResolvedValue({ ok: true })
    const result = await fetchKimiRateLimits({ home })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
  })

  it('401 on a fresh-looking token delegates once and does not loop', async () => {
    writeCreds('fake-revoked', nowSec() + 900)
    probeMock.mockImplementation(async () => {
      writeCreds('fake-rotated', nowSec() + 900)
      return { ok: true }
    })
    fetchMock
      .mockImplementationOnce(async () => new Response('', { status: 401 }))
      .mockImplementationOnce(async () => new Response('', { status: 401 }))
    const result = await fetchKimiRateLimits({ home })
    expect(probeMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.status).toBe('error')
    expect(result.error).toContain('HTTP 401')
  })

  it('does not delegate when the token is fresh and accepted', async () => {
    writeCreds('fake-fresh', nowSec() + 900)
    fetchMock.mockImplementation(async () => okResponse())
    expect((await fetchKimiRateLimits({ home })).status).toBe('ok')
    expect(probeMock).not.toHaveBeenCalled()
  })
})
