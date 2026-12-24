import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')

const EMAIL = 'reader@example.com'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const PROFILE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/profile'

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-token-endpoint-'))
  // No access token: the first call refreshes before reading Gmail.
  await saveGoogleAccount({
    email: EMAIL,
    client: { clientId: 'id', clientSecret: 'secret' },
    refreshToken: 'refresh',
    accessToken: null,
    expiresAt: 0,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt: 0
  })
})

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllGlobals()
  rmSync(home.dir, { recursive: true, force: true })
})

it('refreshes and reads Gmail through the main HTTP client without cookies or caching', async () => {
  const seen: [string, RequestInit['credentials'], RequestInit['cache'], string | null][] = []
  setMainHttpClient({
    fetch: async (url, init) => {
      seen.push([
        url,
        init?.credentials,
        init?.cache,
        new Headers(init?.headers).get('authorization')
      ])
      return url === TOKEN_URL
        ? Response.json({ access_token: 'fresh', expires_in: 3600 })
        : Response.json({ emailAddress: EMAIL })
    },
    proxySession: () => null
  })
  vi.stubGlobal('fetch', () => Promise.reject(new Error('direct connection')))

  const api = await googleApi(EMAIL)
  await api.get('gmail', PROFILE_URL, (body) => body)

  expect(seen).toEqual([
    [TOKEN_URL, 'omit', 'no-store', null],
    [PROFILE_URL, 'omit', 'no-store', 'Bearer fresh']
  ])
})
