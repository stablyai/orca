import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { keepConnectedLinearLogin, readWorkspaceLogin, saveWorkspaceLogin } =
  await import('./linear-login-store')
const { testConnection } = await import('./linear-account-client')
const { clearToken } = await import('./linear-token-store')

const WORKSPACE = 'org-1'
const EXPIRED = { accessToken: 'old', refreshToken: 'r1', expiresAt: 1, clientId: 'client-1' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

function serve(tokenEndpoint: () => Response | Promise<Response>): void {
  setMainHttpClient({
    fetch: async (url, init) => {
      if (url === 'https://api.linear.app/oauth/token') {
        return tokenEndpoint()
      }
      if (new Headers(init?.headers).get('authorization') !== 'Bearer new') {
        return json(401, { errors: [{ message: 'Authentication required' }] })
      }
      const organization = { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
      return json(200, {
        data: { viewer: { id: 'u1', displayName: 'Ada', organization }, organization }
      })
    },
    proxySession: () => null
  })
}

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'linear-token-store-'))
  await keepConnectedLinearLogin(EXPIRED, {
    identity: { userId: 'u1', name: 'Ada', handle: 'Ada' },
    workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
  })
})

afterEach(async () => {
  await clearToken()
  setMainHttpClient(null)
  rmSync(home.dir, { recursive: true, force: true })
})

describe('a saved Linear login whose expired token cannot be refreshed', () => {
  it.each<[string, () => Response]>([
    [
      'the network is down',
      () => {
        throw new TypeError('fetch failed')
      }
    ],
    [
      'the answer is cut off',
      () =>
        new Response(
          new ReadableStream({ start: (controller) => controller.error(new TypeError('reset')) })
        )
    ],
    ['Linear answers 503', () => new Response('down', { status: 503 })],
    ['Linear answers 429', () => json(429, { error: 'rate_limited' })]
  ])('is kept when %s', async (_name, answer) => {
    serve(answer)
    expect(await testConnection(WORKSPACE)).toEqual({
      ok: false,
      error: 'Linear token refresh temporarily unavailable. Please try again.'
    })
    expect(await readWorkspaceLogin(WORKSPACE)).toEqual(EXPIRED)
  })

  it.each<[string, () => Response]>([
    ['the grant is revoked', () => json(400, { error: 'invalid_grant' })],
    ['the client is refused', () => json(401, { error: 'invalid_client' })],
    ['the answer has no token', () => json(200, {})]
  ])('is cleared when %s', async (_name, answer) => {
    serve(answer)
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    expect(await readWorkspaceLogin(WORKSPACE)).toBeNull()
  })

  it('gives way to a sign-in made during the failed refresh', async () => {
    const signedInAgain = {
      accessToken: 'new',
      refreshToken: 'r2',
      expiresAt: 4_000_000_000_000,
      clientId: 'client-1'
    }
    serve(async () => {
      await saveWorkspaceLogin(WORKSPACE, signedInAgain)
      throw new TypeError('fetch failed')
    })
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
    expect(await readWorkspaceLogin(WORKSPACE)).toEqual(signedInAgain)
  })
})
