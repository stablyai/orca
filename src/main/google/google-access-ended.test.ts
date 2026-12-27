import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GOOGLE_SERVICE_INFO } from '../../shared/google/google-scopes'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { readGoogleAccount, saveGoogleAccount } = await import('./google-credential-store')
const { googleAccessToken, GoogleAccountUnavailableError, refreshGoogleAccount } =
  await import('./google-account-tokens')
const { GoogleConnect } = await import('./google-connect')

const NOW = 1_800_000_000_000
const EMAIL = 'work@acme.com'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

const OLD_RECORD = {
  email: EMAIL,
  client: { clientId: 'id', clientSecret: 'secret' },
  refreshToken: 'refresh',
  accessToken: 'access',
  expiresAt: NOW + 3_600_000,
  grantedScopes: [...GOOGLE_SERVICE_INFO.gmail.scopes],
  choices: ['gmail' as const],
  status: 'connected' as const,
  services: [],
  connectedAt: NOW - 1_000
}

const refresh = (answer: () => Response) =>
  refreshGoogleAccount(EMAIL, { now: () => NOW, http: async () => answer() }, true)

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-access-ended-'))
  await saveGoogleAccount(OLD_RECORD)
})

afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe('a Google account whose access ended', () => {
  it('never serves a still-fresh token with send access as recovered read-only Gmail', async () => {
    await saveGoogleAccount({
      ...OLD_RECORD,
      choices: [],
      grantedScopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send'
      ]
    })
    await expect(
      googleAccessToken(EMAIL, { now: () => NOW, http: async () => json(503, {}) })
    ).rejects.toBeInstanceOf(GoogleAccountUnavailableError)
    expect(await readGoogleAccount(EMAIL)).toMatchObject({
      status: 'reconnect',
      accessToken: null,
      refreshToken: null,
      choices: ['gmail-readonly']
    })
  })

  it('can revoke a saved grant even when its Gmail access is too broad to use', async () => {
    await saveGoogleAccount({
      ...OLD_RECORD,
      choices: ['gmail-readonly']
    })
    const grants = new Set(['refresh'])
    const connect = new GoogleConnect({
      http: async (url, init) => {
        const token = new URLSearchParams(String(init?.body)).get('token')
        if (
          String(url) === 'https://oauth2.googleapis.com/revoke' &&
          token &&
          grants.delete(token)
        ) {
          return json(200, {})
        }
        return json(400, { error: 'invalid_request' })
      }
    })
    expect((await connect.disconnect(EMAIL, true)).revoked).toBe(true)
    expect(grants.has('refresh')).toBe(false)
    expect(await readGoogleAccount(EMAIL)).toBeNull()
  })

  it('discards a refreshed token with broader Gmail access than the read-only connection', async () => {
    await saveGoogleAccount({
      ...OLD_RECORD,
      choices: ['gmail-readonly'],
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly']
    })
    await refresh(() =>
      json(200, {
        access_token: 'broader-access',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/gmail.modify',
        token_type: 'Bearer'
      })
    )
    expect(await readGoogleAccount(EMAIL)).toMatchObject({
      status: 'reconnect',
      refreshToken: null,
      accessToken: null,
      choices: ['gmail-readonly'],
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly']
    })
    const connect = new GoogleConnect({ http: async () => json(503, {}) })
    expect((await connect.disconnect(EMAIL, true)).revoked).toBe(false)
  })

  it('does not leave Gmail ready when a refresh drops its read-only grant', async () => {
    await saveGoogleAccount({
      ...OLD_RECORD,
      choices: ['gmail-readonly', 'calendar'],
      grantedScopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/calendar.events'
      ],
      services: [{ service: 'gmail', state: 'ready' }]
    })
    await refresh(() =>
      json(200, {
        access_token: 'calendar-only',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/calendar.events'
      })
    )
    expect(await readGoogleAccount(EMAIL)).toMatchObject({
      status: 'connected',
      accessToken: 'calendar-only',
      choices: ['gmail-readonly', 'calendar'],
      services: [{ service: 'gmail', state: 'needs-permission' }]
    })
  })

  it('does not restore Gmail write access when a reconnect reuses the refresh token during a check', async () => {
    const narrowed = {
      ...OLD_RECORD,
      accessToken: 'read-only-access',
      choices: ['gmail-readonly' as const],
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      connectedAt: NOW
    }
    const connect = new GoogleConnect({
      now: () => NOW,
      http: async () => {
        await saveGoogleAccount(narrowed)
        return json(200, {})
      }
    })
    await connect.checkAccounts()
    expect(await readGoogleAccount(EMAIL)).toEqual(narrowed)
  })

  it('does not apply an in-flight refresh to a newer read-only sign-in with the same refresh token', async () => {
    const signIn = {
      ...OLD_RECORD,
      connectedAt: NOW,
      choices: ['gmail-readonly' as const],
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      accessToken: 'new-read-only-token'
    }
    const result = await refreshGoogleAccount(
      EMAIL,
      {
        now: () => NOW,
        http: async () => {
          await saveGoogleAccount(signIn)
          return json(200, { access_token: 'previous-write-token', expires_in: 3600 })
        }
      },
      true
    )
    expect(result).toEqual(signIn)
    expect(await readGoogleAccount(EMAIL)).toEqual(signIn)
  })

  it.each(['admin_policy_enforced', 'deleted_client', 'org_internal'])(
    'ends access on Google refusing with %s',
    async (error) => {
      await refresh(() => json(400, { error }))
      expect(await readGoogleAccount(EMAIL)).toMatchObject({
        status: 'reconnect',
        googleError: { error }
      })
    }
  )

  it('stays connected through a Google outage, a rate limit or an unknown request error', async () => {
    for (const answer of [
      () => json(503, { error: 'backendError' }),
      () => json(429, { error: 'rate_limit_exceeded' }),
      () => json(400, { error: 'invalid_request' })
    ]) {
      await refresh(answer)
      expect(await readGoogleAccount(EMAIL)).toEqual(OLD_RECORD)
    }
  })

  it('stays Reconnect when Google ends the grant while a check probes its services', async () => {
    let ended = false
    const connect = new GoogleConnect({
      now: () => NOW,
      http: async (input) => {
        if (String(input) !== TOKEN_URL && !ended) {
          ended = true
          await refresh(() => json(400, { error: 'invalid_grant' }))
        }
        return json(200, {})
      }
    })
    const [view] = await connect.checkAccounts()
    expect(view?.status).toBe('reconnect')
    expect((await readGoogleAccount(EMAIL))?.status).toBe('reconnect')
  })
})
