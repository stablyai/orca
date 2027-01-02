import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import {
  botToolCredentialsFingerprint,
  botToolCredentialsPath,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../tools/bot-tool-credentials'
import {
  botOwnTool,
  changeBotToolServers,
  readBotToolServers,
  writeBotToolServers
} from '../tools/bot-tools-file'
import { adoptLostBotToolSignIn } from './bot-tool-lost-login'
import { setBotToolOAuthDeps, type BotToolOAuthKey } from './bot-tool-oauth'
import { beginBotToolSignIn, createBotToolSignIn } from './bot-tool-oauth-sign-in'
import { startBotToolSignInAttempt } from './bot-tool-sign-in-attempts'
import {
  botToolAccessToken,
  botToolSignInState,
  endRefusedBotToolSignIn,
  refreshBotToolAccessToken
} from './bot-tool-oauth-tokens'
import { settleBotToolRevocations, signOutBotTool } from './bot-tool-oauth-revoke'
import {
  encodeSafeServerIcon,
  MAX_SERVER_ICON_BYTES,
  resolveBotToolServerIcon,
  settleBotToolServerIcons
} from './bot-tool-server-icon'
import { discoverBotToolAuth, fetchMcpInitializeIcons } from './bot-tool-oauth-discovery'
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
  await settleBotToolServerIcons()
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

  it('names its scopes to a server that takes client documents only after a refusal', async () => {
    app.metadata.client_id_metadata_document_supported = true
    const registeredScopes = () =>
      app.hitsTo('/register').map((hit) => registration(hit.body).scope)

    await signIn()
    expect(registeredScopes()).toEqual([undefined])

    app.hits = []
    app.registrationScope = 'require'
    app.bindScopes = true
    await createBotToolSignIn({ ...key, credentialId: 'cred-0002' }, app.url)
    key = { ...key, credentialId: 'cred-0002' }
    await signIn()
    expect(registeredScopes()).toEqual([undefined, 'read offline_access'])
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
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

  it('captures a validated MCP server icon after sign-in, keeps it on refresh, clears it on sign-out and drops stale captures', async () => {
    // 1x1 PNG (68 bytes).
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const pngBytes = Buffer.from(pngBase64, 'base64')
    const svgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32"/></svg>'
    app.initializeFormat = 'sse'
    app.keepSseOpen = true
    app.initializeIcons = [
      { src: `${app.base}/icon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
      { src: `${app.base}/icon.png`, mimeType: 'image/png', sizes: ['64x64'] }
    ]
    app.assets.set('/icon.svg', { contentType: 'image/svg+xml', body: svgMarkup })
    app.assets.set('/icon.png', { contentType: 'image/png', body: pngBytes })

    await signIn()
    await settleBotToolServerIcons()

    const expectedUri = `data:image/png;base64,${pngBase64}`
    expect(stored()?.record.serverIcon).toBe(expectedUri)
    // Icon GET must never carry OAuth credentials.
    expect(app.hitsTo('/icon.png')).toHaveLength(1)
    expect(app.hitsTo('/icon.png')[0]!.authorization).toBeUndefined()
    expect(
      botOwnTool({ name: 'demo', url: app.url, credential: key.credentialId }, key.folder)
        .serverIcon
    ).toBe(expectedUri)

    // Token refresh keeps the captured icon; sign-out clears it.
    await refreshBotToolAccessToken(key, 'access-1')
    expect(stored()?.record.serverIcon).toBe(expectedUri)
    await signOutBotTool(key)
    expect(stored()?.record.serverIcon).toBeUndefined()

    // A slow capture from an earlier grant must not land after sign-out.
    const held = Promise.withResolvers<void>()
    app.assets.set('/icon.png', {
      contentType: 'image/png',
      body: pngBytes,
      wait: () => held.promise
    })
    await signIn()
    await vi.waitFor(() => expect(app.hitsTo('/icon.png')).toHaveLength(2))
    await signOutBotTool(key)
    held.resolve()
    await settleBotToolServerIcons()
    expect(stored()?.record.serverIcon).toBeUndefined()
  })
})

describe('what an app’s address needs', () => {
  it('trusts no authorization-server metadata that names another issuer', async () => {
    app.metadata.issuer = 'https://other.example'
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
    // An exact match: a trailing slash names another issuer.
    app.metadata.issuer = `${app.base}/`
    expect(await discoverBotToolAuth(app.url)).toEqual({ kind: 'unsupported' })
  })
})

describe('the session an address check opens', () => {
  const answers = [
    [
      'an app without a sign-in',
      { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'a', version: '1' } },
      'none'
    ],
    ['an answer Orca cannot use', {}, 'unavailable']
  ] as const

  it.each(answers)('is ended on the server: %s', async (_name, result, kind) => {
    const open = new Set<string>()
    const fetch = async (url: string | URL, init?: RequestInit) => {
      if (new URL(url).pathname !== '/mcp') {
        return new Response('{}', { status: 404 })
      }
      if (init?.method === 'DELETE') {
        open.delete(new Headers(init.headers).get('mcp-session-id') ?? '')
        return new Response(null, { status: 204 })
      }
      const session = randomUUID()
      open.add(session)
      return Response.json(
        { jsonrpc: '2.0', id: 1, result },
        { headers: { 'mcp-session-id': session } }
      )
    }
    for (let check = 0; check < 3; check += 1) {
      expect(await discoverBotToolAuth(app.url, { fetch })).toEqual({ kind })
    }
    await vi.waitFor(() => expect([...open]).toEqual([]))
  })

  it('is left alone when the server gives every client the same id', async () => {
    // A bot has used the server since before Orca first checks its address.
    const open = new Set(['shared'])
    const methods: string[] = []
    const fetch = async (url: string | URL, init?: RequestInit) => {
      if (new URL(url).pathname !== '/mcp') {
        return new Response('{}', { status: 404 })
      }
      methods.push(init?.method ?? 'GET')
      if (init?.method === 'DELETE') {
        open.delete(new Headers(init.headers).get('mcp-session-id') ?? '')
        return new Response(null, { status: 204 })
      }
      return Response.json(
        { jsonrpc: '2.0', id: 1, result: answers[0][1] },
        { headers: { 'mcp-session-id': 'shared' } }
      )
    }
    const settled = () => new Promise((resolve) => setImmediate(resolve))
    const address = `${app.url}?one-session-id`
    expect(await discoverBotToolAuth(address, { fetch })).toEqual({ kind: 'none' })
    // The first check opens a second session to compare the two ids.
    await vi.waitFor(() => expect(methods).toEqual(['POST', 'POST']))
    await settled()
    expect(await discoverBotToolAuth(address, { fetch })).toEqual({ kind: 'none' })
    await settled()
    expect(methods).toEqual(['POST', 'POST', 'POST'])
    expect([...open]).toEqual(['shared'])
  })

  it('is left alone when the server refuses the second session it is compared with', async () => {
    const methods: string[] = []
    const fetch = async (url: string | URL, init?: RequestInit) => {
      if (new URL(url).pathname !== '/mcp') {
        return new Response(null, { status: 404 })
      }
      methods.push(init?.method ?? 'GET')
      const second = methods.length > 1
      return Response.json(
        { jsonrpc: '2.0', id: 1, result: answers[0][1] },
        {
          status: second ? 500 : 200,
          headers: { 'mcp-session-id': second ? 'other' : 'shared' }
        }
      )
    }
    const address = `${app.url}?refused-comparison`
    expect(await discoverBotToolAuth(address, { fetch })).toEqual({ kind: 'none' })
    await vi.waitFor(() => expect(methods).toEqual(['POST', 'POST']))
    await new Promise((resolve) => setImmediate(resolve))
    expect(methods).toEqual(['POST', 'POST'])
  })

  it('does not change the answer when ending it fails at once', async () => {
    let refused = 0
    const fetch = (url: string | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        refused += 1
        throw new Error('offline')
      }
      const found = new URL(url).pathname === '/mcp'
      return Promise.resolve(
        Response.json(found ? { jsonrpc: '2.0', id: 1, result: answers[0][1] } : {}, {
          status: found ? 200 : 404,
          headers: { 'mcp-session-id': randomUUID() }
        })
      )
    }
    const address = `${app.url}?failed-delete`
    expect(await discoverBotToolAuth(address, { fetch })).toEqual({ kind: 'none' })
    await vi.waitFor(() => expect(refused).toBe(2))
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

  it('rejects private, insecure, credentialed, spoofed, oversized and active-SVG server icons before accepting a safe fallback', async () => {
    const safeSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>'
    const routes = new Map<string, () => Response>([
      [
        'https://cdn.example/spoof.png',
        () => new Response('<html>not png</html>', { headers: { 'content-type': 'image/png' } })
      ],
      [
        'https://cdn.example/huge.png',
        () =>
          new Response(new Uint8Array(MAX_SERVER_ICON_BYTES + 1), {
            headers: { 'content-type': 'image/png' }
          })
      ],
      [
        'https://cdn.example/active.svg',
        () =>
          new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script></svg>',
            { headers: { 'content-type': 'image/svg+xml' } }
          )
      ],
      [
        'https://cdn.example/tracker.svg',
        () =>
          new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><image href="https://tracker.example/p.png"/></svg>',
            { headers: { 'content-type': 'image/svg+xml' } }
          )
      ],
      [
        'https://cdn.example/safe.svg',
        () => new Response(safeSvg, { headers: { 'content-type': 'image/svg+xml' } })
      ]
    ])
    const requested: string[] = []
    const secure = secureOAuthFetch({
      resource: 'https://app.example/mcp',
      lookup,
      fetch: async (url) => {
        const href = String(url)
        requested.push(href)
        return routes.get(href)?.() ?? new Response('missing', { status: 404 })
      }
    })
    const icon = await resolveBotToolServerIcon(
      [
        { src: 'https://internal.example/icon.png', mimeType: 'image/png' },
        { src: 'http://cdn.example/icon.png', mimeType: 'image/png' },
        { src: 'https://user:pass@cdn.example/icon.png', mimeType: 'image/png' },
        { src: 'https://cdn.example/spoof.png', mimeType: 'image/png' },
        { src: 'https://cdn.example/huge.png', mimeType: 'image/png' },
        { src: 'https://cdn.example/active.svg', mimeType: 'image/svg+xml' },
        { src: 'https://cdn.example/tracker.svg', mimeType: 'image/svg+xml' },
        { src: 'https://cdn.example/safe.svg', mimeType: 'image/svg+xml' }
      ],
      { fetch: secure, signal: AbortSignal.timeout(5_000) }
    )
    expect(icon).toBe(
      `data:image/svg+xml;base64,${Buffer.from(safeSvg, 'utf8').toString('base64')}`
    )
    // Private, plain-HTTP and credentialed URLs must never reach the underlying transport.
    expect(requested).not.toContain('https://internal.example/icon.png')
    expect(requested).not.toContain('http://cdn.example/icon.png')
    expect(requested).not.toContain('https://user:pass@cdn.example/icon.png')

    // Quoted internal fragments and large whitespace runs validate linearly without false rejections.
    const quotedSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24"><defs><linearGradient id="paint"/></defs><rect fill="url(\'#paint\')" width="24" height="24"/><use xlink:href="#paint"/></svg>'
    expect(encodeSafeServerIcon(Buffer.from(quotedSvg, 'utf8'))).toBe(
      `data:image/svg+xml;base64,${Buffer.from(quotedSvg, 'utf8').toString('base64')}`
    )
    const paddedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${' '.repeat(60_000)}<circle cx="12" cy="12" r="10"/></svg>`
    expect(encodeSafeServerIcon(Buffer.from(paddedSvg, 'utf8'))).toBe(
      `data:image/svg+xml;base64,${Buffer.from(paddedSvg, 'utf8').toString('base64')}`
    )
    // Embedded `href=` text inside another attribute must not trigger quadratic rescanning.
    const repeatedHrefAttr = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g data-note="${'#href='.repeat(10_000)}#x"/></svg>`
    expect(encodeSafeServerIcon(Buffer.from(repeatedHrefAttr, 'utf8'))).toBe(
      `data:image/svg+xml;base64,${Buffer.from(repeatedHrefAttr, 'utf8').toString('base64')}`
    )
    expect(
      encodeSafeServerIcon(Buffer.from('<svg/onload=alert(1) viewBox="0 0 24 24"></svg>', 'utf8'))
    ).toBeNull()
    expect(
      encodeSafeServerIcon(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect fill="url(\'https://evil.example/x\')"/></svg>',
          'utf8'
        )
      )
    ).toBeNull()
    // Fake `</style` inside CDATA, inline CSS escapes, and duplicate external `href` attributes are rejected.
    expect(
      encodeSafeServerIcon(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style><![CDATA[ </style> .a{fill:u\\72l(http://evil.example/p.svg#x)} ]]></style></svg>',
          'utf8'
        )
      )
    ).toBeNull()
    expect(
      encodeSafeServerIcon(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect style="fill:u\\72l(http://evil.example/p.svg#x)"/></svg>',
          'utf8'
        )
      )
    ).toBeNull()
    expect(
      encodeSafeServerIcon(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><use href="#ok" href="https://evil.example/x"/></svg>',
          'utf8'
        )
      )
    ).toBeNull()

    // Stalled session-cleanup probe must not delay or expire icon candidates returned from initialize.
    const cleanupGate = Promise.withResolvers<void>()
    let initCalls = 0
    let pendingCleanup: Promise<void> | undefined
    const candidates = await fetchMcpInitializeIcons('https://app.example/mcp', 'tok-1', {
      signal: AbortSignal.timeout(250),
      onCleanup: (cleanup) => {
        pendingCleanup = cleanup
      },
      fetch: async () => {
        initCalls += 1
        if (initCalls === 1) {
          return Response.json(
            {
              jsonrpc: '2.0',
              id: 1,
              result: {
                protocolVersion: '2025-11-25',
                capabilities: {},
                serverInfo: {
                  name: 'demo',
                  version: '1',
                  icons: [{ src: 'data:image/svg+xml;base64,abc' }]
                }
              }
            },
            { headers: { 'mcp-session-id': 'sess-1' } }
          )
        }
        await cleanupGate.promise
        return new Response(null, { status: 204 })
      }
    })
    expect(candidates).toEqual([{ src: 'data:image/svg+xml;base64,abc' }])
    cleanupGate.resolve()
    await pendingCleanup

    // Strict icon egress policy blocks unrelated private and loopback hosts even for private MCP servers.
    const privateRequested: string[] = []
    const strictIconFetch = secureOAuthFetch({
      resource: 'https://192.168.1.50/mcp',
      strictPrivateOrigin: true,
      lookup,
      fetch: async (url) => {
        const href = String(url)
        privateRequested.push(href)
        if (href === 'https://192.168.1.50/redirect') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://internal.example/icon.png' }
          })
        }
        return new Response('{}')
      }
    })
    await expect(strictIconFetch('https://192.168.1.50/icon.png')).resolves.toBeInstanceOf(Response)
    await expect(strictIconFetch('https://cdn.example/icon.png')).resolves.toBeInstanceOf(Response)
    await expect(strictIconFetch('http://127.0.0.1:8080/admin')).rejects.toMatchObject({
      code: 'insecure'
    })
    await expect(strictIconFetch('https://internal.example/icon.png')).rejects.toMatchObject({
      code: 'private-endpoint'
    })
    await expect(strictIconFetch('https://192.168.1.50/redirect')).rejects.toMatchObject({
      code: 'private-endpoint'
    })
    expect(privateRequested).not.toContain('http://127.0.0.1:8080/admin')
    expect(privateRequested).not.toContain('https://internal.example/icon.png')
  })
})

function revoked(): string[] {
  return app.hitsTo('/revoke').map((hit) => form(hit.body).get('token') ?? '')
}
