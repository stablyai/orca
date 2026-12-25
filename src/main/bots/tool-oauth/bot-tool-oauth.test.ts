import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  botToolCredentialsFingerprint,
  botToolCredentialsPath,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../bot-tool-credentials'
import { changeBotToolServers, readBotToolServers, writeBotToolServers } from '../bot-tools-file'
import { adoptLostBotToolSignIn } from './bot-tool-lost-login'
import { setBotToolOAuthDeps, type BotToolOAuthKey } from './bot-tool-oauth'
import { beginBotToolSignIn, createBotToolSignIn } from './bot-tool-oauth-sign-in'
import { classifyAddedBotTool } from './bot-tool-owned-sign-in'
import { startBotToolSignInAttempt, waitBotToolSignInAttempt } from './bot-tool-sign-in-attempts'
import {
  connectBotToolSignIn,
  finishServedBotToolSignIn,
  setBotToolSignInBrowser
} from './bot-tool-sign-in-flows'
import {
  botToolAccessToken,
  botToolSignInState,
  endRefusedBotToolSignIn,
  refreshBotToolAccessToken
} from './bot-tool-oauth-tokens'
import { settleBotToolRevocations, signOutBotTool } from './bot-tool-oauth-revoke'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import { OAuthFetchRefused, secureOAuthFetch } from './secure-oauth-fetch'
import { FakeApp, form, registration } from './bot-tool-oauth-fake-app.test-support'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

let app: FakeApp
let clock = 1_000_000
let key: BotToolOAuthKey
const REDIRECT = 'http://127.0.0.1:43210/callback'

beforeEach(async () => {
  useBotToolCredentialsRoot(tempDir('bot-tool-oauth-store-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/s, '$1'),
    describeProtectionGap: () => null
  })
  clock = 1_000_000
  setBotToolOAuthDeps({ now: () => clock })
  app = new FakeApp()
  await app.start()
  key = { folder: tempDir('bot-home-'), credentialId: 'cred-0001' }
  await createBotToolSignIn(key, app.url)
})

afterEach(async () => {
  await settleBotToolRevocations()
  app.server.closeAllConnections()
  app.server.close()
  setBotToolOAuthDeps({})
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function signIn(): Promise<void> {
  const attempt = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
  await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
}

const stored = () => readBotToolOAuth(key.folder, key.credentialId)

describe('Orca signing in to a bot’s app', () => {
  it('finishes a local Connect from its pasted return, refusing any other, and stops listening', async () => {
    let page = ''
    setBotToolSignInBrowser(async (url) => {
      page = url
    })
    try {
      await connectBotToolSignIn(key)
      const authorize = new URL(page)
      const redirect = authorize.searchParams.get('redirect_uri')!
      const state = authorize.searchParams.get('state')!
      const code = app.approve(page)

      await expect(
        finishServedBotToolSignIn(key, `${redirect}?code=${code}&state=other&iss=${app.base}`)
      ).rejects.toThrow("That isn't the address this sign-in ends on")
      await expect(
        finishServedBotToolSignIn(key, `${redirect}?state=${state}&iss=${app.base}`)
      ).rejects.toThrow("That isn't the address this sign-in ends on")
      expect(botToolSignInState(key)).toEqual({ state: 'signed-out' })

      await finishServedBotToolSignIn(
        key,
        `${redirect}?code=${code}&state=${state}&iss=${app.base}`
      )
      expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
      await expect(fetch(redirect)).rejects.toThrow()
    } finally {
      setBotToolSignInBrowser(null)
    }
  })

  it('finishes a sign-in another device began, and tells that device', async () => {
    const started = await startBotToolSignInAttempt('device', key, 'routed')
    if (started.state !== 'waiting') {
      throw new Error(started.state)
    }
    const { authorizationUrl, flowId, redirectUri, revision } = started
    const state = new URL(authorizationUrl).searchParams.get('state')
    const code = app.approve(authorizationUrl)

    await finishServedBotToolSignIn(
      key,
      `${redirectUri}?code=${code}&state=${state}&iss=${app.base}`
    )

    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
    await expect(waitBotToolSignInAttempt('device', flowId, revision)).resolves.toMatchObject({
      state: 'done'
    })
    await expect(fetch(redirectUri)).rejects.toThrow()
  })

  it('registers as Orca and signs in with PKCE, the exact resource and offline access', async () => {
    const attempt = await beginBotToolSignIn(key, { redirectUri: REDIRECT })

    expect(app.hitsTo('/register')[0]!.body).toMatchObject({
      client_name: 'Orca',
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      scope: 'read offline_access',
      token_endpoint_auth_method: 'none'
    })
    const url = new URL(attempt.authorizationUrl)
    expect(url.origin + url.pathname).toBe(`${app.base}/authorize`)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('resource')).toBe(app.url)
    expect(url.searchParams.get('scope')).toBe('read offline_access')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT)
    expect(url.searchParams.get('state')).toBe(attempt.state)
    expect(botToolSignInState(key)).toEqual({ state: 'signed-out' })

    await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })

    const exchange = form(app.hitsTo('/token')[0]!.body)
    expect(exchange.get('resource')).toBe(app.url)
    expect(exchange.get('redirect_uri')).toBe(REDIRECT)
    expect(exchange.get('client_id')).toBe('orca-client')
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
    expect(await botToolAccessToken(key)).toEqual({ token: 'access-1', grant: 1 })
    // The sealed file never holds a token in the clear.
    expect(readFileSync(botToolCredentialsPath(key.folder), 'utf8')).not.toContain('"access-1"')
  })

  it('drops refresh_token where a server refuses it, and signs in without a refresh token', async () => {
    // Penpot: authorization_code alone; its /register rejects any other grant type.
    app.metadata.grant_types_supported = ['authorization_code']
    app.rejectUnknownGrants = true
    app.refreshTokens = false

    await signIn()

    expect(app.hitsTo('/register').map((hit) => registration(hit.body).grant_types)).toEqual([
      ['authorization_code', 'refresh_token'],
      ['authorization_code']
    ])
    expect(app.registeredScope).toBe('read offline_access')
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: true })
    expect(await botToolAccessToken(key)).toEqual({ token: 'access-1', grant: 1 })
  })

  it('keeps refresh_token where a server accepts it without listing it', async () => {
    app.metadata.grant_types_supported = ['authorization_code']

    await signIn()

    expect(app.hitsTo('/register').map((hit) => registration(hit.body).grant_types)).toEqual([
      ['authorization_code', 'refresh_token']
    ])
  })

  it('registers the scope it asks for at a server that binds a client to its scopes', async () => {
    app.bindScopes = true
    await signIn()
    expect(app.registeredScope).toBe('read offline_access')
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
    expect(stored()?.record.client).toMatchObject({ scope: 'read offline_access' })

    await signIn()
    expect(app.hitsTo('/register')).toHaveLength(1)
  })

  it('registers anew when the stored registration lacks a scope now wanted', async () => {
    app.bindScopes = true
    app.metadata.scopes_supported = ['read']
    await signIn()
    expect(app.registeredScope).toBe('read')

    app.metadata.scopes_supported = ['read', 'offline_access']
    await signIn()
    expect(app.hitsTo('/register')).toHaveLength(2)
    expect(app.registeredScope).toBe('read offline_access')
  })

  it('signs in as before at a server that ignores or refuses a scope at registration', async () => {
    app.registrationScope = 'ignore'
    const ignored = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    expect(new URL(ignored.authorizationUrl).searchParams.get('scope')).toBe('read offline_access')
    await ignored.complete({ code: app.approve(ignored.authorizationUrl), iss: app.base })
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })

    const refusing = { folder: tempDir('bot-home-'), credentialId: 'cred-0004' }
    await createBotToolSignIn(refusing, app.url)
    app.registrationScope = 'refuse'
    const refused = await beginBotToolSignIn(refusing, { redirectUri: REDIRECT })
    expect(app.hitsTo('/register').map((hit) => registration(hit.body).scope)).toEqual([
      'read offline_access',
      'read offline_access',
      undefined
    ])
    expect(new URL(refused.authorizationUrl).searchParams.get('scope')).toBe('read offline_access')
    await refused.complete({ code: app.approve(refused.authorizationUrl), iss: app.base })
    expect(botToolSignInState(refusing)).toEqual({ state: 'signed-in', limited: false })
  })

  it('declares no scope at a server that takes metadata documents, and still asks for all of them', async () => {
    app.metadata.client_id_metadata_document_supported = true
    for (let round = 0; round < 2; round += 1) {
      const attempt = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
      expect(new URL(attempt.authorizationUrl).searchParams.get('scope')).toBe(
        'read offline_access'
      )
      await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
    }
    // Registered once, with no scope, and that registration serves the next sign-in too.
    expect(app.hitsTo('/register').map((hit) => registration(hit.body).scope)).toEqual([undefined])
  })

  it('asks only for the default scope a server ties an undeclared client to', async () => {
    app.metadata.client_id_metadata_document_supported = true
    app.bindScopes = true
    app.defaultScope = 'read'
    const attempt = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    expect(new URL(attempt.authorizationUrl).searchParams.get('scope')).toBe('read')
    await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
    expect(botToolSignInState(key)).toMatchObject({ state: 'signed-in' })
  })

  it('keeps a scoped registration for its own sign-in only once the server takes metadata documents', async () => {
    await signIn()
    app.metadata.client_id_metadata_document_supported = true

    const abandoned = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    abandoned.cancel()
    expect(app.hitsTo('/register').map((hit) => registration(hit.body).scope)).toEqual([
      'read offline_access',
      undefined
    ])
    expect(stored()?.record.client).toMatchObject({ scope: 'read offline_access' })
    expect(await refreshBotToolAccessToken(key, 'access-1')).toEqual({
      token: 'access-2',
      grant: 1
    })
    expect(app.hitsTo('/register')).toHaveLength(2)

    await signIn()
    expect(stored()?.record.client).not.toHaveProperty('scope')
  })

  it('refuses a return from another issuer, a second use and an expired attempt', async () => {
    const wrongIssuer = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    await expect(
      wrongIssuer.complete({
        code: app.approve(wrongIssuer.authorizationUrl),
        iss: 'https://evil.example'
      })
    ).rejects.toMatchObject({ code: 'issuer-mismatch' })
    await expect(wrongIssuer.complete({ code: 'code-x', iss: app.base })).rejects.toMatchObject({
      code: 'superseded'
    })

    const missingIss = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    await expect(missingIss.complete({ code: 'code-y' })).rejects.toMatchObject({
      code: 'issuer-mismatch'
    })

    const late = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    clock += 5 * 60_000 + 1
    await expect(
      late.complete({ code: app.approve(late.authorizationUrl), iss: app.base })
    ).rejects.toMatchObject({ code: 'expired' })
    expect(app.hitsTo('/token')).toHaveLength(0)
    expect(botToolSignInState(key)).toEqual({ state: 'signed-out' })
  })

  it('ignores a return with another state, and ends on a denial read only after the state', async () => {
    const attempt = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    const code = app.approve(attempt.authorizationUrl)
    expect(attempt.owns(new URLSearchParams({ state: 'forged', error: 'access_denied' }))).toBe(
      false
    )
    expect(
      attempt.owns(
        new URLSearchParams([
          ['state', attempt.state],
          ['state', attempt.state]
        ])
      )
    ).toBe(false)

    // A mangled return of its own spends nothing: the real one still finishes.
    for (const mangled of [
      [
        ['state', attempt.state],
        ['code', code],
        ['code', 'other']
      ],
      [
        ['state', attempt.state],
        ['code', code],
        ['iss', app.base],
        ['iss', app.base]
      ],
      [
        ['state', attempt.state],
        ['code', code],
        ['error', 'access_denied']
      ],
      [['state', attempt.state]]
    ]) {
      await expect(
        attempt.completeFromCallback(new URLSearchParams(mangled))
      ).rejects.toMatchObject({ code: 'superseded' })
    }
    expect(app.hitsTo('/token')).toHaveLength(0)

    await attempt.completeFromCallback(
      new URLSearchParams({ state: attempt.state, code, iss: app.base })
    )
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })

    const denied = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    await expect(
      denied.completeFromCallback(
        new URLSearchParams({ state: denied.state, error: 'access_denied' })
      )
    ).rejects.toMatchObject({ code: 'denied' })
  })

  it('shares one refresh between calls refused together and stores the rotated token first', async () => {
    await signIn()
    const fingerprint = botToolCredentialsFingerprint(key.folder, new Set([key.credentialId]))

    const answers = await Promise.all(
      Array.from({ length: 5 }, () => refreshBotToolAccessToken(key, 'access-1'))
    )

    expect(answers).toEqual(Array.from({ length: 5 }, () => ({ token: 'access-2', grant: 1 })))
    const refreshes = app
      .hitsTo('/token')
      .filter((hit) => form(hit.body).get('grant_type') === 'refresh_token')
    expect(refreshes).toHaveLength(1)
    expect(form(refreshes[0]!.body).get('refresh_token')).toBe('refresh-1')
    expect(form(refreshes[0]!.body).get('resource')).toBe(app.url)
    expect(stored()?.record.tokens).toMatchObject({
      access_token: 'access-2',
      refresh_token: 'refresh-2'
    })
    // A refresh is not a new sign-in: no chat restarts and no editor goes stale.
    expect(botToolCredentialsFingerprint(key.folder, new Set([key.credentialId]))).toBe(fingerprint)
  })

  it('keeps the refresh token when the app sends none, and refreshes ahead of expiry', async () => {
    await signIn()
    app.rotate = false
    clock += 3600_000 - 30_000
    expect(await botToolAccessToken(key)).toEqual({ token: 'access-2', grant: 1 })
    expect(stored()?.record.tokens?.refresh_token).toBe('refresh-1')
  })

  it('drops the tokens when the app ends the grant, and keeps them on a server error', async () => {
    await signIn()
    app.tokenAnswer = async () => [503, { error: 'temporarily_unavailable' }]
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })

    app.tokenAnswer = async () => [400, { error: 'invalid_grant' }]
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(botToolSignInState(key)).toEqual({ state: 'lost' })
    expect(stored()?.record.client).toMatchObject({ client_id: 'orca-client' })
  })

  it('ends a sign-in the app refused right after a refresh, never one a refresh replaced', async () => {
    await signIn()
    await refreshBotToolAccessToken(key, 'access-1')
    const rotated = stored()

    await endRefusedBotToolSignIn(key, 'access-1')
    expect(stored()).toEqual(rotated)

    await endRefusedBotToolSignIn(key, 'access-2')
    expect(botToolSignInState(key)).toEqual({ state: 'lost' })
    expect(stored()?.record.tokens).toBeUndefined()
    expect(stored()?.record.obtainedAt).toBeUndefined()
    expect(stored()?.record.client).toMatchObject({ client_id: 'orca-client' })
    expect(stored()?.grant).toBe(rotated?.grant)
    await settleBotToolRevocations()
    expect(revoked()).toEqual([])
  })

  it('lets no refresh that finishes after a sign-out bring the sign-in back', async () => {
    await signIn()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    app.tokenAnswer = async () => {
      await held
      return [
        200,
        { access_token: 'late-access', token_type: 'Bearer', refresh_token: 'late-refresh' }
      ]
    }
    const refreshing = refreshBotToolAccessToken(key, 'access-1')
    await vi.waitFor(() => expect(app.hitsTo('/token')).toHaveLength(2))

    await signOutBotTool(key)
    release()

    expect(await refreshing).toBeNull()
    expect(botToolSignInState(key)).toEqual({ state: 'signed-out' })
    await settleBotToolRevocations()
    expect(revoked()).toEqual(
      expect.arrayContaining(['refresh-1', 'access-1', 'late-refresh', 'late-access'])
    )
  })

  it('revokes nothing a late refresh earned while a newer sign-in holds the same client', async () => {
    await signIn()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    app.tokenAnswer = async () => {
      await held
      return [
        200,
        { access_token: 'late-access', token_type: 'Bearer', refresh_token: 'late-refresh' }
      ]
    }
    const refreshing = refreshBotToolAccessToken(key, 'access-1')
    await vi.waitFor(() => expect(app.hitsTo('/token')).toHaveLength(2))

    await signIn()
    release()
    await refreshing
    await settleBotToolRevocations()

    expect(stored()?.record.tokens?.access_token).toBe('access-2')
    expect(revoked()).toEqual([])
  })

  it('refuses to start a sign-in on a computer with no keyring, before asking its app anything', async () => {
    setSecretStore({
      isEncryptionAvailable: () => false,
      encryptString: (text) => Buffer.from(text, 'utf8'),
      decryptString: () => {
        throw new Error('no keyring')
      },
      describeProtectionGap: () => null
    })
    const signedOut = { folder: tempDir('bot-home-'), credentialId: 'cred-0002' }
    await createBotToolSignIn(signedOut, app.url)
    await expect(startBotToolSignInAttempt('phone', signedOut, 'paste')).resolves.toMatchObject({
      state: 'failed',
      code: 'no-keyring'
    })

    // Sealed while the keyring was there: kept as it is, for when the keyring is back.
    const sealed = readFileSync(botToolCredentialsPath(key.folder), 'utf8')
    await expect(
      adoptLostBotToolSignIn(key.folder, key.credentialId, app.url, 'unreadable')
    ).rejects.toMatchObject({ code: 'no-keyring' })
    expect(readFileSync(botToolCredentialsPath(key.folder), 'utf8')).toBe(sealed)
    expect(app.hits).toEqual([])
  })

  it('gives every waiter a refresh that couldn’t be stored, never an unhandled failure', async () => {
    await signIn()
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: () => {
        throw new Error('key store unavailable')
      },
      decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/s, '$1'),
      describeProtectionGap: () => null
    })
    const waiting = new AbortController()
    await expect(refreshBotToolAccessToken(key, 'access-1', waiting.signal)).rejects.toThrow(
      'key store unavailable'
    )
    expect(stored()?.record.tokens?.access_token).toBe('access-1')
  })

  it('adds a tool and its signed-out sign-in in one transaction', async () => {
    const folder = tempDir('bot-home-')
    await changeBotToolServers(
      folder,
      (servers) => [...servers, { name: 'app', url: app.url, credential: 'cred-0002' }],
      undefined,
      undefined,
      new Map([['cred-0002', { url: app.url, signIn: true as const }]])
    )
    expect(botToolSignInState({ folder, credentialId: 'cred-0002' })).toEqual({
      state: 'signed-out'
    })
  })

  it('adds neither the tool nor its sign-in when the sign-in can’t be stored', async () => {
    const folder = tempDir('bot-home-')
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: () => {
        throw new Error('key store unavailable')
      },
      decryptString: (cipher) => cipher.toString('utf8'),
      describeProtectionGap: () => null
    })
    await expect(
      changeBotToolServers(
        folder,
        (servers) => [...servers, { name: 'app', url: app.url, credential: 'cred-0003' }],
        undefined,
        undefined,
        new Map([['cred-0003', { url: app.url, signIn: true as const }]])
      )
    ).rejects.toThrow('key store unavailable')
    expect(await readBotToolServers(folder)).toEqual([])
    expect(readBotToolOAuth(folder, 'cred-0003')).toBeNull()
  })

  it('lets no refusal that arrives after a newer sign-in drop it', async () => {
    await signIn()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    app.tokenAnswer = async () => {
      await held
      return [400, { error: 'invalid_grant' }]
    }
    const refreshing = refreshBotToolAccessToken(key, 'access-1')
    await vi.waitFor(() => expect(app.hitsTo('/token')).toHaveLength(2))

    await signIn()
    release()
    await refreshing

    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
    expect(stored()?.grant).toBe(2)
  })

  it('revokes the refresh token, then the access token, when the tool is removed', async () => {
    await writeBotToolServers(key.folder, [
      { name: 'app', url: app.url, credential: key.credentialId }
    ])
    await signIn()

    await changeBotToolServers(key.folder, () => [])
    await settleBotToolRevocations()

    expect(stored()).toBeNull()
    expect(revoked()).toEqual(['refresh-1', 'access-1'])
  })

  it('makes a new address a new sign-in and ends the old one', async () => {
    await writeBotToolServers(key.folder, [
      { name: 'app', url: app.url, credential: key.credentialId }
    ])
    await signIn()

    await changeBotToolServers(key.folder, () => [
      { name: 'app', url: `${app.base}/other`, credential: key.credentialId }
    ])
    await settleBotToolRevocations()

    expect(stored()).toBeNull()
    expect(revoked()).toEqual(['refresh-1', 'access-1'])
  })
})

describe('what an app’s address needs', () => {
  it('needs Orca’s sign-in when it challenges and offers registration', async () => {
    expect(await discoverBotToolAuth(app.url)).toMatchObject({
      kind: 'oauth',
      issuer: app.base,
      resource: app.url,
      scope: 'read'
    })
  })

  it('is unsupported with neither registration nor a metadata document for a public client, and unavailable on a server error', async () => {
    delete app.metadata.registration_endpoint
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
    app.metadata.client_id_metadata_document_supported = true
    expect(await discoverBotToolAuth(app.url)).toMatchObject({ kind: 'oauth', issuer: app.base })
    // Orca's document names no secret: a token endpoint that wants one can't take it.
    app.metadata.token_endpoint_auth_methods_supported = ['client_secret_basic']
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
    delete app.metadata.token_endpoint_auth_methods_supported
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
    const fetch = async () => new Response('busy', { status: 503 })
    expect(await discoverBotToolAuth(app.url, { fetch })).toEqual({ kind: 'unavailable' })
  })

  it('needs nothing only when an open answer is a real MCP initialize result', async () => {
    const initialize = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        serverInfo: { name: 'x', version: '1' }
      }
    })
    const answering =
      (body: string, type: string) =>
      async (url: string | URL): Promise<Response> =>
        String(url).endsWith('/mcp')
          ? new Response(body, { status: 200, headers: { 'content-type': type } })
          : new Response('', { status: 404 })
    expect(
      await discoverBotToolAuth(app.url, { fetch: answering('{}', 'application/json') })
    ).toEqual({ kind: 'unavailable' })
    const incomplete = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: '2025-06-18', capabilities: {} }
    })
    expect(
      await discoverBotToolAuth(app.url, { fetch: answering(incomplete, 'application/json') })
    ).toEqual({ kind: 'unavailable' })
    expect(
      await discoverBotToolAuth(app.url, { fetch: answering(initialize, 'application/json') })
    ).toEqual({ kind: 'none' })
    expect(
      await discoverBotToolAuth(app.url, {
        fetch: answering(`event: message\ndata: ${initialize}\n\n`, 'text/event-stream')
      })
    ).toEqual({ kind: 'none' })
  })

  it('trusts no authorization-server metadata that names another issuer', async () => {
    app.metadata.issuer = 'https://other.example'
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
    // An exact match: a trailing slash names another issuer.
    app.metadata.issuer = `${app.base}/`
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
  })

  it('says which private sign-in server a public app named, without asking it', async () => {
    const asked: string[] = []
    setBotToolOAuthDeps({
      lookup: async (host) => [host === 'iam.corp.example' ? '10.0.0.5' : '93.184.216.34'],
      fetch: async (url) => {
        asked.push(new URL(url).host)
        return String(url).endsWith('/mcp')
          ? new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer' } })
          : Response.json({
              resource: 'https://app.example/mcp',
              authorization_servers: ['https://iam.corp.example/oauth2/']
            })
      }
    })
    await expect(
      classifyAddedBotTool({ name: 'app', url: 'https://app.example/mcp' })
    ).rejects.toThrow(
      'This app’s sign-in server, https://iam.corp.example, is on a private address. Orca blocks that for an app on a public address.'
    )

    const added = { ...key, credentialId: 'cred-0002' }
    await createBotToolSignIn(added, 'https://app.example/mcp')
    for (const mode of ['routed', 'paste'] as const) {
      // The code stays one that clients from before `privateOrigin` have words for.
      expect(await startBotToolSignInAttempt('device', added, mode)).toMatchObject({
        state: 'failed',
        code: 'unavailable',
        privateOrigin: 'https://iam.corp.example'
      })
    }
    expect(new Set(asked)).toEqual(new Set(['app.example']))
  })

  it('probes plain-http off-loopback servers for open MCP, refuses 401/403 and non-http schemes, and short-circuits saved-tool probes', async () => {
    const lan = 'http://lan-mcp.internal:49374/mcp'
    const init = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        serverInfo: { name: 'lan', version: '1' }
      }
    })
    const open = async () =>
      new Response(init, { status: 200, headers: { 'content-type': 'application/json' } })
    expect(await discoverBotToolAuth(lan, { fetch: open })).toEqual({ kind: 'none' })
    for (const status of [401, 403]) {
      const denied = async () => new Response('denied', { status })
      expect(await discoverBotToolAuth(lan, { fetch: denied })).toEqual({ kind: 'unsupported' })
    }
    expect(
      await discoverBotToolAuth(lan, { fetch: async () => new Response('miss', { status: 404 }) })
    ).toEqual({ kind: 'unavailable' })
    let called = false
    const spy = async () => ((called = true), new Response('ok', { status: 200 }))
    expect(await discoverBotToolAuth('ftp://lan-mcp.internal/mcp', { fetch: spy })).toEqual({
      kind: 'unsupported'
    })
    expect(
      await discoverBotToolAuth(lan, { clientRefusalIsUnsupported: true, fetch: spy })
    ).toEqual({ kind: 'unsupported' })
    expect(called).toBe(false)
  })
})

describe('the fetch every sign-in request goes through', () => {
  const lookup = async (host: string) =>
    host === 'internal.example' ? ['10.0.0.5'] : ['93.184.216.34']

  it('refuses plain http off this machine and a private endpoint for a public app', async () => {
    const fetch = async () => new Response('{}')
    const secure = secureOAuthFetch({ resource: 'https://app.example/mcp', lookup, fetch })
    await expect(secure('http://auth.example/token')).rejects.toMatchObject({ code: 'insecure' })
    await expect(secure('https://internal.example/token')).rejects.toMatchObject({
      code: 'private-endpoint'
    })
    expect(await (await secure('https://auth.example/token')).text()).toBe('{}')
  })

  it('keeps endpoint checks for a public app that also lists a private address', async () => {
    const fetch = async () => new Response('{}')
    const mixed = async (host: string) =>
      host === 'app.example' ? ['93.184.216.34', '::1'] : await lookup(host)
    const secure = secureOAuthFetch({ resource: 'https://app.example/mcp', lookup: mixed, fetch })
    await expect(secure('https://internal.example/token')).rejects.toMatchObject({
      code: 'private-endpoint'
    })
  })

  it('refuses to carry a body to another origin, and too many redirects', async () => {
    const fetch = async (url: string | URL) =>
      new Response(null, {
        status: 307,
        headers: { location: String(url).includes('loop') ? '/loop' : 'https://other.example/x' }
      })
    const secure = secureOAuthFetch({ resource: 'https://app.example/mcp', lookup, fetch })
    await expect(
      secure('https://auth.example/token', { method: 'POST', body: 'code=1' })
    ).rejects.toMatchObject({
      code: 'redirect-origin'
    })
    await expect(secure('https://auth.example/loop')).rejects.toMatchObject({
      code: 'too-many-redirects'
    })
  })

  it('bounds an address lookup that never answers by the request deadline', async () => {
    const hangingLookup = () => new Promise<readonly string[]>(() => undefined)
    const fetch = async () => new Response('{}')
    await expect(
      secureOAuthFetch({
        resource: 'https://app.example/mcp',
        lookup: hangingLookup,
        fetch,
        deadlineMs: 20
      })('https://auth.example/token')
    ).rejects.toMatchObject({ code: 'timeout' })
  })

  it('refuses an oversized body and an endpoint that never finishes', async () => {
    const big = async () => new Response(new Uint8Array(1024 * 1024 + 1))
    await expect(
      secureOAuthFetch({ resource: 'https://app.example/mcp', lookup, fetch: big })(
        'https://auth.example/m'
      )
    ).rejects.toBeInstanceOf(OAuthFetchRefused)
    const hang = (_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      )
    await expect(
      secureOAuthFetch({
        resource: 'https://app.example/mcp',
        lookup,
        fetch: hang,
        deadlineMs: 20
      })('https://auth.example/m')
    ).rejects.toMatchObject({ code: 'timeout' })
  })
})

function revoked(): string[] {
  return app.hitsTo('/revoke').map((hit) => form(hit.body).get('token') ?? '')
}
