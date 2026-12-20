import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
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
import { setBotToolOAuthDeps, type BotToolOAuthKey } from './bot-tool-oauth'
import { beginBotToolSignIn, createBotToolSignIn } from './bot-tool-oauth-sign-in'
import {
  botToolAccessToken,
  botToolSignInState,
  endRefusedBotToolSignIn,
  refreshBotToolAccessToken
} from './bot-tool-oauth-tokens'
import { settleBotToolRevocations, signOutBotTool } from './bot-tool-oauth-revoke'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import { OAuthFetchRefused } from './secure-oauth-fetch'

type Hit = { method: string; path: string; body: URLSearchParams | Record<string, unknown> | null }

/** An MCP app on 127.0.0.1 that is also its own authorization server. */
class FakeApp {
  server!: Server
  base = ''
  hits: Hit[] = []
  metadata: Record<string, unknown> = {}
  challenges = new Map<string, string>()
  /** Answers the next token request instead of the normal flow. */
  tokenAnswer: ((params: URLSearchParams) => Promise<[number, unknown]>) | null = null
  issued = 0
  rotate = true
  /** How `/register` treats a requested scope: kept, dropped from the answer, or refused. */
  registrationScope: 'keep' | 'ignore' | 'refuse' = 'keep'
  /** Rejects an authorize request for any scope the client wasn't registered with. */
  bindScopes = false
  registeredScope = ''

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    this.base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    this.metadata = {
      issuer: this.base,
      authorization_endpoint: `${this.base}/authorize`,
      token_endpoint: `${this.base}/token`,
      registration_endpoint: `${this.base}/register`,
      revocation_endpoint: `${this.base}/revoke`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['read', 'offline_access'],
      authorization_response_iss_parameter_supported: true
    }
  }

  get url(): string {
    return `${this.base}/mcp`
  }

  /** What the user's browser does after approving: the code for this authorization URL. */
  approve(authorizationUrl: string): string {
    const url = new URL(authorizationUrl)
    if (this.bindScopes) {
      const registered = new Set(this.registeredScope.split(' ').filter(Boolean))
      const asked = (url.searchParams.get('scope') ?? '').split(' ').filter(Boolean)
      if (!asked.every((scope) => registered.has(scope))) {
        throw new Error('invalid_scope')
      }
    }
    const code = `code-${this.challenges.size + 1}`
    this.challenges.set(code, url.searchParams.get('code_challenge') ?? '')
    return code
  }

  hitsTo(path: string): Hit[] {
    return this.hits.filter((hit) => hit.path === path)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk))
    }
    const text = Buffer.concat(chunks).toString('utf8')
    const path = (req.url ?? '').split('?')[0]!
    const body = !text
      ? null
      : req.headers['content-type']?.includes('json')
        ? z.record(z.string(), z.unknown()).parse(JSON.parse(text))
        : new URLSearchParams(text)
    this.hits.push({ method: req.method ?? '', path, body })
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(value))
    }
    if (path === '/mcp') {
      json(
        401,
        { error: 'unauthorized' },
        {
          'www-authenticate': `Bearer resource_metadata="${this.base}/.well-known/oauth-protected-resource/mcp", scope="read"`
        }
      )
    } else if (path === '/.well-known/oauth-protected-resource/mcp') {
      json(200, {
        resource: this.url,
        authorization_servers: [this.base],
        scopes_supported: ['read']
      })
    } else if (path === '/.well-known/oauth-authorization-server') {
      json(200, this.metadata)
    } else if (path === '/register') {
      const { scope, ...rest } = registration(body)
      if (scope && this.registrationScope === 'refuse') {
        json(400, { error: 'invalid_client_metadata' })
        return
      }
      this.registeredScope = (this.registrationScope === 'keep' && scope) || ''
      json(201, {
        ...rest,
        ...(this.registrationScope === 'keep' && scope ? { scope } : {}),
        client_id: 'orca-client'
      })
    } else if (path === '/token') {
      const params = form(body)
      if (this.tokenAnswer) {
        const answer = this.tokenAnswer
        this.tokenAnswer = null
        const [status, value] = await answer(params)
        json(status, value)
        return
      }
      if (params.get('grant_type') === 'authorization_code') {
        const challenge = this.challenges.get(params.get('code') ?? '')
        const verifier = createHash('sha256')
          .update(params.get('code_verifier') ?? '')
          .digest('base64url')
        if (!challenge || challenge !== verifier) {
          json(400, { error: 'invalid_grant' })
          return
        }
        this.challenges.delete(params.get('code')!)
      }
      this.issued += 1
      json(200, {
        access_token: `access-${this.issued}`,
        token_type: 'Bearer',
        expires_in: 3600,
        ...(this.rotate || params.get('grant_type') === 'authorization_code'
          ? { refresh_token: `refresh-${this.issued}` }
          : {})
      })
    } else if (path === '/revoke') {
      res.writeHead(200)
      res.end()
    } else {
      json(404, {})
    }
  }
}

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
  vi.restoreAllMocks()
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

  it('logs refresh failures without replaying a possibly rotated token', async () => {
    await signIn()
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    app.tokenAnswer = async () => [
      503,
      { error: 'temporarily_unavailable', error_description: 'secret refresh-1 access-1' }
    ]
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(app.hitsTo('/token')).toHaveLength(2)
    expect(stored()?.record.tokens?.refresh_token).toBe('refresh-1')
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
    expect(warnings.mock.calls).toEqual([['[bot-tool-oauth] refresh failed: HTTP 503']])

    expect(await refreshBotToolAccessToken(key, 'access-1')).toEqual({
      token: 'access-2',
      grant: 1
    })
    expect(stored()?.record.tokens?.refresh_token).toBe('refresh-2')
    app.tokenAnswer = async () => [200, { access_token: 'secret malformed token' }]
    expect(await refreshBotToolAccessToken(key, 'access-2')).toBeNull()
    expect(app.hitsTo('/token')).toHaveLength(4)
    expect(warnings.mock.calls).toEqual([
      ['[bot-tool-oauth] refresh failed: HTTP 503'],
      ['[bot-tool-oauth] refresh failed: invalid token response']
    ])

    app.tokenAnswer = async () => [400, { error: 'invalid_grant' }]
    expect(await refreshBotToolAccessToken(key, 'access-2')).toBeNull()
    expect(botToolSignInState(key)).toEqual({ state: 'lost' })
    expect(stored()?.record.client).toMatchObject({ client_id: 'orca-client' })
    expect(warnings).toHaveBeenLastCalledWith('[bot-tool-oauth] refresh failed: HTTP 400')
  })

  it.each([
    {
      error: new TypeError('fetch failed', {
        cause: Object.assign(new Error('secret endpoint access-1'), {
          code: 'UND_ERR_CONNECT_TIMEOUT'
        })
      }),
      reason: 'timeout'
    },
    { error: new TypeError('secret endpoint access-1'), reason: 'network error' },
    {
      error: new OAuthFetchRefused('private-endpoint', 'https://secret.example'),
      reason: 'request refused: private-endpoint'
    }
  ])(
    'logs $reason without exposing transport details or losing the grant',
    async ({ error, reason }) => {
      await signIn()
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      let failure: Error | undefined = error
      setBotToolOAuthDeps({
        now: () => clock,
        fetch: async (url, init) => {
          if (String(url).endsWith('/token') && failure) {
            const rejected = failure
            failure = undefined
            throw rejected
          }
          return fetch(url, init)
        }
      })
      expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
      expect(stored()?.record.tokens?.refresh_token).toBe('refresh-1')
      expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
      expect(warnings.mock.calls).toEqual([[`[bot-tool-oauth] refresh failed: ${reason}`]])
      expect(await refreshBotToolAccessToken(key, 'access-1')).toEqual({
        token: 'access-2',
        grant: 1
      })
    }
  )

  it('keeps a discovery rate limit over a fallback 404 until metadata is trusted', async () => {
    await signIn()
    const entry = stored()
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let recoverMetadata = false
    setBotToolOAuthDeps({
      now: () => clock,
      fetch: async (url, init) => {
        const path = new URL(url).pathname
        if (path === '/.well-known/oauth-authorization-server') {
          return new Response('secret refresh-1 access-1', { status: 429 })
        }
        if (path === '/.well-known/openid-configuration') {
          return recoverMetadata
            ? Response.json({
                ...app.metadata,
                jwks_uri: `${app.base}/jwks`,
                subject_types_supported: ['public'],
                id_token_signing_alg_values_supported: ['RS256']
              })
            : new Response('secret fallback endpoint', { status: 404 })
        }
        return fetch(url, init)
      }
    })
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(app.hitsTo('/token')).toHaveLength(1)
    expect(stored()).toEqual(entry)
    expect(warnings.mock.calls).toEqual([['[bot-tool-oauth] refresh failed: HTTP 429']])

    recoverMetadata = true
    app.tokenAnswer = async () => [400, { error: 'invalid_grant' }]
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(botToolSignInState(key)).toEqual({ state: 'lost' })
    expect(warnings).toHaveBeenLastCalledWith('[bot-tool-oauth] refresh failed: HTTP 400')
  })

  it('keeps a discovery transport failure over a fallback 404 until metadata is trusted', async () => {
    await signIn()
    const entry = stored()
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let recoverMetadata = false
    setBotToolOAuthDeps({
      now: () => clock,
      fetch: async (url, init) => {
        const path = new URL(url).pathname
        if (path === '/.well-known/oauth-authorization-server') {
          throw new TypeError('network failure')
        }
        if (path === '/.well-known/openid-configuration') {
          return recoverMetadata
            ? Response.json({
                ...app.metadata,
                jwks_uri: `${app.base}/jwks`,
                subject_types_supported: ['public'],
                id_token_signing_alg_values_supported: ['RS256']
              })
            : new Response('secret fallback endpoint', { status: 404 })
        }
        return fetch(url, init)
      }
    })
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(app.hitsTo('/token')).toHaveLength(1)
    expect(stored()).toEqual(entry)
    expect(warnings.mock.calls).toEqual([['[bot-tool-oauth] refresh failed: network error']])

    recoverMetadata = true
    app.tokenAnswer = async () => [400, { error: 'invalid_grant' }]
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(botToolSignInState(key)).toEqual({ state: 'lost' })
    expect(warnings).toHaveBeenLastCalledWith('[bot-tool-oauth] refresh failed: HTTP 400')
  })

  it('logs untrusted metadata without sending the refresh token to its endpoint', async () => {
    await signIn()
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    app.metadata.issuer = 'https://secret.example'
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(app.hitsTo('/token')).toHaveLength(1)
    expect(stored()?.record.tokens?.refresh_token).toBe('refresh-1')
    expect(warnings.mock.calls).toEqual([
      ['[bot-tool-oauth] refresh failed: missing or untrusted issuer metadata']
    ])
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

  it('is unsupported without dynamic registration, and unavailable on a server error', async () => {
    delete app.metadata.registration_endpoint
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

function form(body: Hit['body']): URLSearchParams {
  if (!(body instanceof URLSearchParams)) {
    throw new Error('expected a form body')
  }
  return body
}

function registration(body: Hit['body']): Record<string, unknown> & { scope?: string } {
  if (!body || body instanceof URLSearchParams) {
    throw new Error('expected a JSON body')
  }
  return z.looseObject({ scope: z.string().optional() }).parse(body)
}

function revoked(): string[] {
  return app.hitsTo('/revoke').map((hit) => form(hit.body).get('token') ?? '')
}
