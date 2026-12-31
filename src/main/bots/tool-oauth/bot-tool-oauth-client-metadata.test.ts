import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { readBotToolOAuth, useBotToolCredentialsRoot } from '../tools/bot-tool-credentials'
import { setBotToolOAuthDeps, type BotToolOAuthKey } from './bot-tool-oauth'
import { beginBotToolSignIn, createBotToolSignIn } from './bot-tool-oauth-sign-in'
import { botToolSignInState, refreshBotToolAccessToken } from './bot-tool-oauth-tokens'
import { settleBotToolRevocations, signOutBotTool } from './bot-tool-oauth-revoke'
import { botToolRedirectUri } from './bot-tool-sign-in-flows'
import { FakeApp, form } from './bot-tool-oauth-fake-app.test-support'
import { orcaClientMetadata } from './bot-tool-oauth-client-metadata.test-support'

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

  beforeEach(async () => {
    useBotToolCredentialsRoot(tempDir('bot-tool-oauth-store-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/s, '$1'),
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

  it('keeps the requested scope when the server offers both registration and the document', async () => {
    app.metadata.client_id_metadata_document_supported = true
    app.bindScopes = true
    const first = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    expect(app.hitsTo('/register')).toHaveLength(1)
    expect(app.hitsTo('/register')[0]!.body).toMatchObject({ scope: 'read offline_access' })
    await first.complete({ code: app.approve(first.authorizationUrl), iss: app.base })

    const second = await beginBotToolSignIn(key, { redirectUri: REDIRECT })
    expect(app.hitsTo('/register')).toHaveLength(1)
    await second.complete({ code: app.approve(second.authorizationUrl), iss: app.base })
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
