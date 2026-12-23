import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../../shared/secure-storage/credential-protection-requirement'
import { readBotToolOAuth, useBotToolCredentialsRoot } from '../bot-tool-credentials'
import {
  ORCA_CLIENT_METADATA_URL,
  setBotToolOAuthDeps,
  type BotToolOAuthKey
} from './bot-tool-oauth'
import { beginBotToolSignIn, createBotToolSignIn } from './bot-tool-oauth-sign-in'
import { botToolSignInState, refreshBotToolAccessToken } from './bot-tool-oauth-tokens'
import { settleBotToolRevocations, signOutBotTool } from './bot-tool-oauth-revoke'
import { botToolRedirectUri } from './bot-tool-sign-in-flows'
import { FakeApp, form } from './bot-tool-oauth-fake-app.test-support'
import {
  clientDocumentAllows,
  orcaClientMetadata
} from './bot-tool-oauth-client-metadata.test-support'

describe('Orca’s client ID metadata document', () => {
  it('names the client id Orca sends, as a public client returning to Orca on any loopback port', () => {
    const document = orcaClientMetadata()
    expect(document.client_id).toBe(ORCA_CLIENT_METADATA_URL)
    expect(document.token_endpoint_auth_method).toBe('none')
    expect(document.grant_types).toEqual(['authorization_code', 'refresh_token'])
    // A scope here would be required, and locked on the consent page, for everyone.
    expect(document).not.toHaveProperty('scope')
    // No port: a server comparing exact strings would take only that one port.
    expect(document.redirect_uris).toEqual(['http://127.0.0.1/callback'])
    for (const port of [43210, 61234]) {
      const request = new URLSearchParams({
        client_id: ORCA_CLIENT_METADATA_URL,
        redirect_uri: botToolRedirectUri(port)
      })
      expect(clientDocumentAllows(request, 'authorization_code')).toBe(true)
    }
  })
})

describe('signing in with Orca’s client ID metadata document', () => {
  // Every sign-in made with Orca's client ID metadata document names this address: it must never move.
  const CLIENT_METADATA_URL = 'https://orca.dev/docs/oauth/client-metadata.json'
  const REDIRECT = 'http://127.0.0.1:43210/callback'
  const dirs: string[] = []
  const tempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
  let app: FakeApp
  /** What Orca's document address answers with. */
  let published: () => Promise<Response>
  let key: BotToolOAuthKey

  let trusted = true

  beforeEach(async () => {
    trusted = true
    useBotToolCredentialsRoot(tempDir('bot-tool-oauth-store-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/s, '$1'),
      describeSealing: () =>
        trusted ? { kind: 'os-keychain' } : { kind: 'none', reason: 'locked' },
      describeProtectionGap: () => null
    })
    published = async () => Response.json(orcaClientMetadata())
    setBotToolOAuthDeps({ now: () => 1_000_000, documentFetch: () => published() })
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
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function signIn(): Promise<void> {
    const attempt = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
  }

  const onlyDocument = (): void => {
    delete app.metadata.registration_endpoint
    app.metadata.client_id_metadata_document_supported = true
  }

  const stored = () => readBotToolOAuth(key.folder, key.credentialId)
  const revoked = (): string[] =>
    app.hitsTo('/revoke').map((hit) => form(hit.body).get('token') ?? '')

  it('saves and refreshes a document sign-in only behind the protection check', async () => {
    onlyDocument()
    await signIn()
    const before = stored()
    setRequireOsBackedCredentialProtectionResolver(() => true)
    trusted = false
    const hits = app.hitsTo('/token').length
    await expect(refreshBotToolAccessToken(key, 'access-1')).rejects.toThrow(
      'OS-backed protection is required'
    )
    expect(app.hitsTo('/token')).toHaveLength(hits)
    await expect(signIn()).rejects.toThrow()
    expect(stored()).toEqual(before)
  })

  it('signs in and refreshes as its client ID metadata document where the server can’t register it', async () => {
    delete app.metadata.registration_endpoint
    app.metadata.client_id_metadata_document_supported = true
    // The server takes only what the checked-in document allows; each sign-in has its own port.
    for (const port of [43210, 43211]) {
      const attempt = await beginBotToolSignIn(key, { redirectUri: botToolRedirectUri(port) })
      const url = new URL(attempt.authorizationUrl)
      expect(url.searchParams.get('client_id')).toBe(CLIENT_METADATA_URL)
      expect(url.searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${port}/callback`)
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
      expect(url.searchParams.get('scope')).toBe('read offline_access')
      await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
    }
    expect(await refreshBotToolAccessToken(key, 'access-2')).toEqual({
      token: 'access-3',
      grant: 2
    })

    expect(app.hitsTo('/register')).toHaveLength(0)
    const tokenRequests = app.hitsTo('/token').map((hit) => form(hit.body))
    expect(tokenRequests.map((params) => params.get('grant_type'))).toEqual([
      'authorization_code',
      'authorization_code',
      'refresh_token'
    ])
    for (const params of tokenRequests) {
      expect(params.get('client_id')).toBe(CLIENT_METADATA_URL)
      expect(params.get('resource')).toBe(app.url)
    }
    expect(stored()?.record).toMatchObject({
      redirectUri: 'http://127.0.0.1:43211/callback',
      tokens: { access_token: 'access-3', refresh_token: 'refresh-3' }
    })
    expect(stored()?.record.client).toEqual({ client_id: CLIENT_METADATA_URL })
  })

  it('keeps registering where the server also takes its metadata document', async () => {
    app.metadata.client_id_metadata_document_supported = true
    await signIn()
    await signIn()
    expect(app.hitsTo('/register')).toHaveLength(1)
    expect(stored()?.record.client).toMatchObject({ client_id: 'orca-client' })

    // Registration gone: the document takes over, and the registration's sign-in ends.
    delete app.metadata.registration_endpoint
    await signIn()
    expect(stored()?.record.client).toEqual({ client_id: CLIENT_METADATA_URL })
    await settleBotToolRevocations()
    expect(revoked()).toEqual(['refresh-2', 'access-2'])
    expect(app.hitsTo('/revoke').map((hit) => form(hit.body).get('client_id'))).toEqual([
      'orca-client',
      'orca-client'
    ])

    // Registration back: Orca registers again rather than reuse the document's client id.
    app.metadata.registration_endpoint = `${app.base}/register`
    await signIn()
    expect(app.hitsTo('/register')).toHaveLength(2)
    expect(stored()?.record.client).toMatchObject({ client_id: 'orca-client' })
  })

  it('opens no page that can’t work at a server that only takes a document', async () => {
    onlyDocument()
    for (const answer of [
      new Response(null, { status: 404 }),
      Response.json({ ...orcaClientMetadata(), client_id: 'https://orca.dev/other.json' })
    ]) {
      published = async () => answer
      await expect(signIn()).rejects.toMatchObject({ code: 'unavailable' })
    }
    expect(app.hitsTo('/token')).toHaveLength(0)

    // What only this computer may get says nothing about the server, which can still read it.
    const oversized = JSON.stringify({ ...orcaClientMetadata(), client_id: 'x'.repeat(70_000) })
    const answers: (() => Promise<Response>)[] = [
      () => Promise.reject(new TypeError('fetch failed')),
      async () => new Response('<html>Blocked</html>', { status: 403 }),
      async () => new Response(null, { status: 302, headers: { location: 'https://proxy.test/' } }),
      async () => new Response('<html>Sign in to this network</html>'),
      async () => new Response(oversized)
    ]
    for (const answer of answers) {
      published = answer
      await signIn()
    }
    expect(stored()?.record.client).toEqual({ client_id: CLIENT_METADATA_URL })
    expect(app.hitsTo('/token')).toHaveLength(answers.length)
  })

  it('stays signed in when the server can’t read its document, and recovers by itself', async () => {
    onlyDocument()
    await signIn()
    app.tokenAnswer = async () => [401, { error: 'invalid_client' }]
    expect(await refreshBotToolAccessToken(key, 'access-1')).toBeNull()
    expect(botToolSignInState(key)).toMatchObject({ state: 'lost' })
    expect(stored()?.record.tokens).toMatchObject({ refresh_token: 'refresh-1' })
    expect(revoked()).toEqual([])

    expect(await refreshBotToolAccessToken(key, 'access-1')).toEqual({
      token: 'access-2',
      grant: 1
    })
    expect(botToolSignInState(key)).toEqual({ state: 'signed-in', limited: false })
  })

  it('leaves one sign-in alone when another with the same client starts or ends', async () => {
    onlyDocument()
    await signIn()
    const second = { folder: tempDir('bot-home-'), credentialId: 'cred-0002' }
    await createBotToolSignIn(second, app.url)
    const attempt = await beginBotToolSignIn(second, { redirectUri: REDIRECT })
    await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
    expect(revoked()).toEqual([])

    await signOutBotTool(second)
    await settleBotToolRevocations()
    expect(revoked()).toEqual(['refresh-2', 'access-2'])
    expect(await refreshBotToolAccessToken(key, 'access-1')).toEqual({
      token: 'access-3',
      grant: 1
    })
    expect(botToolSignInState(second)).toEqual({ state: 'signed-out' })
  })

  it('ends a document sign-in, and what a late refresh earned, at an issuer the app has left', async () => {
    const other = new FakeApp()
    await other.start()
    for (const server of [app, other]) {
      delete server.metadata.registration_endpoint
      server.metadata.client_id_metadata_document_supported = true
    }
    await signIn()
    const held = Promise.withResolvers<void>()
    const late = { access_token: 'late-access', token_type: 'Bearer', refresh_token: 'late-renew' }
    app.tokenAnswer = async () => (await held.promise, [200, late])
    const refreshing = refreshBotToolAccessToken(key, 'access-1')
    await vi.waitFor(() => expect(app.hitsTo('/token')).toHaveLength(2))

    // Same document client id at the new issuer: a different client all the same.
    app.authorizationServer = other.base
    const moved = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    await moved.complete({ code: other.approve(moved.authorizationUrl), iss: other.base })
    held.resolve()
    await refreshing
    await settleBotToolRevocations()
    other.server.close()
    expect(stored()?.record.issuer).toBe(other.base)
    expect(revoked().sort()).toEqual(['access-1', 'late-access', 'late-renew', 'refresh-1'])
  })
})
