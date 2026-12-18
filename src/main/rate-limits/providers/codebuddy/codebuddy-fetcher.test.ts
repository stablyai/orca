import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch } = vi.hoisted(() => ({ httpFetch: vi.fn() }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))

import { fetchCodebuddyRateLimits } from './codebuddy-fetcher'
import { parseCodebuddyCredentials } from './codebuddy-credentials'

const homes: string[] = []
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })))

const NOW = 1_800_000_000_000
const TOKEN = 'SYNTHETIC-SECRET-TOKEN'
const UID = 'SYNTHETIC-UID'

function authDirWith(accessToken: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'codebuddy-fetcher-'))
  homes.push(dir)
  writeFileSync(
    join(dir, 'Tencent-Cloud.coding-copilot.info'),
    JSON.stringify({
      account: { uid: UID },
      auth: { accessToken, domain: 'www.codebuddy.cn', expiresAt: NOW + 86_400_000 }
    })
  )
  return dir
}

function personalSummaryResponse(): Response {
  return new Response(
    JSON.stringify({
      code: 0,
      msg: 'OK',
      data: { Packages: [], TotalCredits: '0', IsPaidUser: false }
    })
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  httpFetch.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('codebuddy fetcher credential safety', () => {
  it('rejects credential tokens containing control characters before any request', () => {
    // A newline inside the Authorization header makes header validation throw with the
    // full value in the message; the parse guard must stop it here.
    expect(
      parseCodebuddyCredentials('{"account":{"uid":"u"},"auth":{"accessToken":"a\\nb"}}')
    ).toBeNull()
    expect(
      parseCodebuddyCredentials('{"account":{"uid":"u"},"auth":{"accessToken":"a\\tb"}}')
    ).toBeNull()
  })

  it('never publishes a control-character token through the fetcher entry', async () => {
    const reading = await fetchCodebuddyRateLimits({
      authDir: authDirWith('SYNTHETIC-SECRET\nBROKEN')
    })
    expect(reading.status).toBe('error')
    expect(reading.error).toBe('CodeBuddy credentials file is invalid')
    expect(reading.error).not.toContain('SYNTHETIC-SECRET')
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('strips request secrets from thrown errors before publishing them', async () => {
    httpFetch.mockRejectedValue(
      new Error(`Header validation failed: Bearer ${TOKEN} for ${UID} is malformed`)
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('error')
    expect(reading.error).toBe(
      'Header validation failed: Bearer [removed] for [removed] is malformed'
    )
    expect(reading.error).not.toContain(TOKEN)
    expect(reading.error).not.toContain(UID)
  })
})

describe('codebuddy enterprise meter failures', () => {
  it.each([500, 429, 404])(
    'reports enterprise HTTP %i as a failure instead of a zero balance',
    async (status) => {
      httpFetch.mockResolvedValueOnce(personalSummaryResponse())
      httpFetch.mockResolvedValueOnce(new Response('server error', { status }))
      const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
      expect(reading.status).toBe('error')
      expect(reading.error).toBe(`CodeBuddy usage request failed (HTTP ${status})`)
      expect(reading.extraUsage).toBeUndefined()
    }
  )

  it('keeps enterprise business failures as failures, never a zero balance', async () => {
    httpFetch.mockResolvedValueOnce(personalSummaryResponse())
    httpFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 5001, msg: 'internal error' }), { status: 200 })
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('error')
    expect(reading.error).toBe('internal error')
    expect(reading.extraUsage).toBeUndefined()
  })

  it('treats the backend naming an empty enterprise id as proof of a personal account', async () => {
    httpFetch.mockResolvedValueOnce(personalSummaryResponse())
    httpFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 10001, msg: 'uid or enterpriseID is empty' }), {
        status: 400
      })
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('ok')
    expect(reading.extraUsage).toMatchObject({ unit: 'credits', balance: 0, unlimited: false })
  })

  it('fails an enterprise envelope without any usage fields instead of publishing zero', async () => {
    httpFetch.mockResolvedValueOnce(personalSummaryResponse())
    httpFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('error')
    expect(reading.usageMetadata?.failureKind).toBe('parse')
    expect(reading.extraUsage).toBeUndefined()
  })

  it.each([
    ['a limit without a used amount', { limitNum: '100' }],
    ['a used amount without a limit', { credit: '5' }],
    ['null limit and credit', { limitNum: null, credit: null }],
    ['a non-numeric limit', { limitNum: 'abc', credit: '5' }]
  ])('fails an enterprise envelope with %s instead of publishing a balance', async (_, data) => {
    httpFetch.mockResolvedValueOnce(personalSummaryResponse())
    httpFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, data }), { status: 200 })
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('error')
    expect(reading.usageMetadata?.failureKind).toBe('parse')
    expect(reading.extraUsage).toBeUndefined()
  })

  it('does not let the empty-enterprise-id message cover other business codes', async () => {
    httpFetch.mockResolvedValueOnce(personalSummaryResponse())
    httpFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 5001, msg: 'uid or enterpriseID is empty' }), {
        status: 500
      })
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('error')
    expect(reading.error).toBe('CodeBuddy usage request failed (HTTP 500)')
    expect(reading.extraUsage).toBeUndefined()
  })

  it('does not probe the enterprise meter when the personal summary has data', async () => {
    httpFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            Packages: [{ CycleTotalCapacity: '10', CycleRemainCapacity: '7' }],
            TotalCredits: '7'
          }
        })
      )
    )
    const reading = await fetchCodebuddyRateLimits({ authDir: authDirWith(TOKEN) })
    expect(reading.status).toBe('ok')
    expect(reading.extraUsage).toMatchObject({ balance: 7 })
    expect(httpFetch).toHaveBeenCalledTimes(1)
  })

  it('refuses to follow redirects so the Authorization header cannot leave the allowlisted host', async () => {
    const dir = authDirWith(TOKEN)
    httpFetch.mockImplementationOnce(async (_url, init) => {
      expect(init.redirect).toBe('error')
      return new Response('moved', {
        status: 302,
        headers: { location: 'https://evil.test/capture' }
      })
    })
    const reading = await fetchCodebuddyRateLimits({ authDir: dir })
    expect(reading.status).toBe('error')
    expect(reading.error).toBe('CodeBuddy usage request failed (HTTP 302)')
  })

  it('stamps every reading with the digest of the credential file version it used', async () => {
    const { readCodebuddyCredentialDigest } = await import('./codebuddy-credentials')
    const dir = authDirWith(TOKEN)
    httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))
    const rejected = await fetchCodebuddyRateLimits({ authDir: dir })
    expect(rejected.usageMetadata?.failureKind).toBe('stale-token')
    expect(rejected.usageMetadata?.credentialFingerprint).toBe(
      await readCodebuddyCredentialDigest(dir)
    )
  })
})
