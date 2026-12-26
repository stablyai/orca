import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { readGoogleAccount, saveGoogleAccount } = await import('./google-credential-store')
const { runGoogleSignIn } = await import('./google-sign-in-run')
const { GoogleConnect, googleAccountView } = await import('./google-connect')
const { googleAccountApp } = await import('../../shared/google/google-account-app')

const CURRENT = {
  clientId: 'current-id',
  clientSecret: 'current-secret',
  projectId: 'current-project',
  source: 'imported' as const,
  savedAt: 1
}
const OWN = { clientId: 'own-id', clientSecret: 'own-secret' }

function idToken(email: string): string {
  const claims = Buffer.from(JSON.stringify({ sub: `sub-${email}`, email })).toString('base64url')
  return `e30.${claims}.sig`
}

/** Signs in through a fake Google that answers as `signedInAs`; returns the app each step used. */
async function signIn(
  signedInAs: string,
  loginHint?: string,
  { goneApps = [], currentApp = false }: { goneApps?: string[]; currentApp?: boolean } = {}
) {
  const used: { authorize?: string; exchange?: string } = {}
  const http: typeof fetch = async (input, init) => {
    const url = String(input)
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const form = new URLSearchParams(String(init?.body))
      if (form.get('code') === 'orca-key-check') {
        const gone = goneApps.includes(form.get('client_id') ?? '')
        return Response.json({ error: gone ? 'invalid_client' : 'invalid_grant' }, { status: 400 })
      }
      used.exchange = new URLSearchParams(String(init?.body)).get('client_id') ?? undefined
      return Response.json({
        access_token: 'access',
        expires_in: 3600,
        refresh_token: 'refresh',
        scope: 'openid email',
        id_token: idToken(signedInAs)
      })
    }
    return Response.json({})
  }
  let returned: (query: string) => void = () => {}
  const record = await runGoogleSignIn(
    { http, now: () => 1_000, client: () => CURRENT },
    {
      callerLoopbackPort: 4567,
      choices: [],
      openBrowser: false,
      ...(loginHint ? { loginHint } : {}),
      ...(currentApp ? { currentApp } : {})
    },
    {
      signal: new AbortController().signal,
      stopped: () => null,
      onPrompt: (prompt) => {
        const url = new URL(prompt.authorizeUrl)
        used.authorize = url.searchParams.get('client_id') ?? undefined
        returned(`?state=${url.searchParams.get('state')}&code=the-code`)
      },
      nextCode: () => new Promise((resolve) => (returned = resolve))
    }
  )
  return { record, used }
}

async function saveAccount(email: string): Promise<void> {
  await saveGoogleAccount({
    email,
    client: OWN,
    projectId: 'own-project',
    refreshToken: null,
    accessToken: null,
    expiresAt: 0,
    grantedScopes: [],
    status: 'reconnect',
    services: [],
    connectedAt: 500
  })
}

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-sign-in-run-'))
})

afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe('the Google app a sign-in goes through', () => {
  it('is the saved account’s own app when it signs in again', async () => {
    await saveAccount('me@gmail.com')
    const { record, used } = await signIn('me@gmail.com', 'me@gmail.com')
    expect(used).toEqual({ authorize: 'own-id', exchange: 'own-id' })
    expect(record.client).toEqual(OWN)
    expect(record.projectId).toBe('own-project')
    // Its API links and admin requests name that app too, and the view never carries its secret.
    const view = googleAccountView(record)
    expect(googleAccountApp(view, CURRENT)).toEqual({
      clientId: 'own-id',
      projectId: 'own-project'
    })
    expect(JSON.stringify(view)).not.toContain('own-secret')
  })

  it('saves the account Google returned with the app that signed it in', async () => {
    await saveAccount('me@gmail.com')
    const { record } = await signIn('other@gmail.com', 'me@gmail.com')
    expect(record.email).toBe('other@gmail.com')
    expect((await readGoogleAccount('other@gmail.com'))?.client).toEqual(OWN)
    expect((await readGoogleAccount('me@gmail.com'))?.client).toEqual(OWN)
  })
})

it('keeps the saved Google account when reconnect is cancelled during a service check', async () => {
  const email = 'work@example.org'
  await saveAccount(email)
  const original = await readGoogleAccount(email)
  const checking = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  const connect = new GoogleConnect({
    client: () => CURRENT,
    http: async (input) => {
      if (String(input) === 'https://oauth2.googleapis.com/token') {
        return Response.json({
          access_token: 'access',
          expires_in: 3600,
          refresh_token: 'refresh',
          scope: 'openid email https://www.googleapis.com/auth/gmail.modify',
          id_token: idToken(email)
        })
      }
      checking.resolve()
      return response.promise
    }
  })
  const owner = 'desktop'
  const { flowId, revision } = await connect.startSignIn(owner, {
    loginHint: email,
    currentApp: true,
    services: ['gmail'],
    callerLoopbackPort: 4567,
    openBrowser: false
  })
  const { prompt } = await connect.waitSignIn(owner, flowId, revision)
  if (!prompt) {
    throw new Error('Expected a Google sign-in prompt')
  }
  const state = new URL(prompt.authorizeUrl).searchParams.get('state')
  connect.finishSignIn(owner, flowId, `${prompt.redirectUri}?state=${state}&code=the-code`)
  await checking.promise
  const cancelled = connect.cancelSignIn(owner, flowId)
  response.resolve(Response.json({}))
  const result = await cancelled
  expect(await readGoogleAccount(email)).toEqual(original)
  expect(result.phase).toBe('cancelled')
})
