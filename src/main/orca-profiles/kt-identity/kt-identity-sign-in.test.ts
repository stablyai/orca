import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// Local TCP addresses expose a numeric port; Unix socket names are rejected.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import { signInCurrentOrcaProfileWithCode } from '../cloud-auth/profile-cloud-code-sign-in'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { saveOrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import { readFreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { OrcaAccountService } from '../orca-account-service'
import { OrcaServerSignIn } from '../orca-server-sign-in'
import { resolveKtIdentityCloudAuthConfig } from './kt-identity-config'
import {
  createKtIdentityProfile,
  signInWithKtIdentity,
  type KtIdentitySignInOptions
} from './kt-identity-sign-in'
import {
  refreshKtIdentitySession,
  revokeKtIdentitySession,
  selectKtIdentityOrganization
} from './kt-identity-session'

function options(overrides: Partial<KtIdentitySignInOptions> = {}): KtIdentitySignInOptions {
  return {
    clientId: 'orca-desktop',
    clientType: 'orca_desktop',
    deviceName: 'Orca on test-host',
    onPrompt: () => undefined,
    ...overrides
  }
}

describe('KT Identity device sign-in', () => {
  let server: Server
  let config: OrcaCloudAuthConfig
  let userDataPath: string
  let approvalStatus: string
  let expectedClientType: string
  let expectedClientId: string
  let loginCount: number
  let exchangeCount: number
  let requestedHints: (string | undefined)[]
  let verificationUrl: string
  let revokedDeviceIds: string[]
  let revocationAccessTokens: (string | undefined)[]
  let rejectInitialRevocation: boolean

  beforeEach(async () => {
    approvalStatus = 'approved'
    expectedClientType = 'orca_desktop'
    expectedClientId = 'orca-desktop'
    loginCount = 0
    exchangeCount = 0
    requestedHints = []
    verificationUrl = 'https://t.me/kt_official_service_bot?start=login_test'
    revokedDeviceIds = []
    revocationAccessTokens = []
    rejectInitialRevocation = false
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-kt-identity-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(Buffer.from(value).toString('base64')),
      decryptString: (cipher) => Buffer.from(cipher.toString(), 'base64').toString(),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = []
        for await (const chunk of req) {
          chunks.push(Buffer.from(chunk))
        }
        const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {}
        const write = (status: number, value?: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(value === undefined ? undefined : JSON.stringify(value))
        }
        if (req.method === 'POST' && req.url === '/identity/v1/device/sessions') {
          loginCount += 1
          expect(body.client_type).toBe(expectedClientType)
          expect(body.client_id).toBe(expectedClientId)
          requestedHints.push(body.requested_account_hint)
          write(201, {
            session_id: `login-${loginCount}`,
            user_code: '123456',
            opaque_code: `opaque-${loginCount}`,
            login_url: verificationUrl,
            login_deeplink: verificationUrl,
            status: 'pending',
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            interval: 0.001
          })
          return
        }
        if (
          req.method === 'GET' &&
          /^\/identity\/v1\/device\/sessions\/login-\d+$/.test(req.url ?? '')
        ) {
          write(200, {
            user_code: '123456',
            status: approvalStatus,
            expires_at: new Date(Date.now() + 60_000).toISOString()
          })
          return
        }
        const exchange = /^\/identity\/v1\/device\/sessions\/(login-\d+)\/token$/.exec(
          req.url ?? ''
        )
        if (req.method === 'POST' && exchange) {
          exchangeCount += 1
          const id = exchange[1].split('-')[1]
          expect(body.opaque_code).toBe(`opaque-${id}`)
          write(200, {
            access_token: `access-${id}`,
            refresh_token: 'refresh-one',
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
            device_session_id: `device-${id}`,
            subject: 'kt-account-1'
          })
          return
        }
        if (req.method === 'POST' && req.url === '/identity/v1/device/token/refresh') {
          expect(body.refresh_token).toBe('refresh-one')
          write(200, {
            access_token: 'access-refreshed',
            refresh_token: 'refresh-one',
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            refresh_expires_at: new Date(Date.now() + 172_800_000).toISOString(),
            device_session_id: 'device-1',
            subject: 'kt-account-1'
          })
          return
        }
        if (req.method === 'GET' && req.url === '/identity/v1/account/me') {
          expect(req.headers.authorization).toMatch(/^Bearer access-/)
          write(200, {
            account: { id: 'kt-account-1', accountNo: 'KT-001', displayName: 'Test User' },
            profile: { email: 'person@example.test' },
            organizations: [
              {
                workspaceId: 'ws-prod',
                workspaceKey: 'prod',
                workspaceName: 'Production',
                status: 'active',
                membershipStatus: 'active'
              },
              {
                workspaceId: 'ws-dev',
                workspaceKey: 'dev',
                workspaceName: 'Development',
                status: 'active',
                membershipStatus: 'active'
              }
            ]
          })
          return
        }
        if (req.method === 'GET' && req.url === '/v1/desktop/auth/capabilities') {
          write(200, {
            capabilities: { flags: { 'share.create': true, 'relay.use': true }, refreshedAt: 1 }
          })
          return
        }
        const revoke = /^\/identity\/v1\/device\/device-sessions\/(device-\d+)$/.exec(req.url ?? '')
        if (req.method === 'DELETE' && revoke) {
          revocationAccessTokens.push(req.headers.authorization)
          if (rejectInitialRevocation && req.headers.authorization === 'Bearer access-1') {
            rejectInitialRevocation = false
            write(401, { code: 'identity_token_expired' })
            return
          }
          revokedDeviceIds.push(revoke[1])
          write(204)
          return
        }
        write(404, { code: 'unexpected_route' })
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: String(error) }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('expected a local TCP address')
    }
    const origin = `http://127.0.0.1:${address.port}`
    const resolved = resolveKtIdentityCloudAuthConfig(
      {
        KT_IDENTITY_BASE_URL: origin,
        ORCA_CLOUD_CAPABILITIES_URL: `${origin}/v1/desktop/auth/capabilities`
      },
      false
    )
    if (!resolved.configured) {
      throw new Error(resolved.setupMessage)
    }
    config = resolved.config
    vi.stubEnv('ORCA_ACCOUNT_BACKEND', 'kt-identity')
    vi.stubEnv('KT_IDENTITY_BASE_URL', origin)
    vi.stubEnv('ORCA_CLOUD_CAPABILITIES_URL', `${origin}/v1/desktop/auth/capabilities`)
  })

  afterEach(async () => {
    rmSync(userDataPath, { recursive: true, force: true })
    _resetSecretStoreForTests()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('signs in, seals the session, refreshes, changes organization and revokes the device', async () => {
    const prompt = { url: '', userCode: '' }
    const exchange = await signInWithKtIdentity(
      config,
      options({
        onPrompt: (value) => {
          prompt.url = value.verificationUrl
          prompt.userCode = value.userCode
        }
      })
    )
    expect(prompt).toEqual({
      url: 'https://t.me/kt_official_service_bot?start=login_test',
      userCode: '123456'
    })
    expect(exchange.cloud).toMatchObject({
      userId: 'kt-account-1',
      cloudProfileId: 'kt-identity:kt-account-1',
      email: 'person@example.test',
      displayName: 'Test User'
    })
    expect(exchange.capabilities.flags).toMatchObject({ 'share.create': true, 'relay.use': false })
    expect(exchange.deviceSessionId).toBe('device-1')

    const committed = await signInCurrentOrcaProfileWithCode(userDataPath, config, exchange, {
      requireSealedStorage: true
    })
    expect(committed.status).toBe('connected')
    if (committed.status !== 'connected') {
      throw new Error('expected the KT session to be committed')
    }
    const stored = readCloudSession(committed.activeProfileId, userDataPath)
    if (stored.status !== 'found') {
      throw new Error('expected a sealed KT device session')
    }
    expect(stored).toMatchObject({
      persistence: 'encrypted',
      session: { deviceSessionId: 'device-1', refreshToken: 'refresh-one' }
    })

    const active = ensureActiveOrcaProfile(userDataPath)
    saveOrcaCloudSession(committed.activeProfileId, userDataPath, {
      ...stored.session,
      expiresAt: 0
    })
    await expect(
      readFreshOrcaCloudSession({ ...config, provider: undefined }, active, userDataPath)
    ).resolves.toEqual({ status: 'reconnect-required' })

    const selected = await selectKtIdentityOrganization(config, stored.session, 'ws-dev')
    expect(selected.cloud).toMatchObject({ activeOrgId: 'ws-dev', activeOrgName: 'Development' })
    const refreshed = await refreshKtIdentitySession(config, {
      ...stored.session,
      activeOrgId: 'ws-dev'
    })
    expect(refreshed).toMatchObject({
      accessToken: 'access-refreshed',
      refreshToken: 'refresh-one',
      deviceSessionId: 'device-1',
      cloud: { userId: 'kt-account-1', activeOrgId: 'ws-dev' }
    })

    let profileBrowserUrl = ''
    const anotherProfile = await createKtIdentityProfile(
      config,
      stored.session,
      { orgId: 'ws-dev', name: 'Second profile' },
      async (url) => {
        profileBrowserUrl = url
      }
    )
    expect(profileBrowserUrl).toContain('https://t.me/')
    expect(requestedHints).toEqual([undefined, 'KT-001'])
    expect(anotherProfile).toMatchObject({
      deviceSessionId: 'device-2',
      refreshToken: 'refresh-one',
      cloud: { activeOrgId: 'ws-dev' }
    })

    await revokeKtIdentitySession(config, stored.session)
    expect(revokedDeviceIds).toEqual(['device-1'])
  })

  it('signs in and revokes an Orca server through the existing host flow', async () => {
    expectedClientType = 'orca_server'
    expectedClientId = 'orca-server'
    const account = new OrcaAccountService({
      openBrowser: async () => undefined,
      userDataPath: () => userDataPath
    })
    const signIn = new OrcaServerSignIn({ account, machineLabel: () => 'Orca on test-server' })
    try {
      const flow = signIn.startSignIn('test-owner', 'sign-in', { approveInBrowser: true })
      let completed = flow
      while (completed.phase === 'starting' || completed.phase === 'waiting') {
        completed = await signIn.waitSignIn('test-owner', flow.flowId, completed.revision)
      }
      expect(completed).toMatchObject({ phase: 'signedIn' })
      expect(signIn.status()).toMatchObject({
        state: 'signed-in',
        provider: 'kt-identity',
        storage: { kind: 'os-keychain' }
      })
      const saved = readCloudSession(account.getAuthStatus().activeProfileId, userDataPath)
      expect(saved).toMatchObject({
        status: 'found',
        persistence: 'encrypted',
        session: { deviceSessionId: 'device-1' }
      })
    } finally {
      signIn.dispose()
    }
    const signedOut = await account.signOut()
    expect(revokedDeviceIds).toEqual(['device-1'])
    expect(signedOut).toMatchObject({ status: 'signed-out', auth: { state: 'local' } })
  })

  it('cancels without exchanging a device token', async () => {
    approvalStatus = 'pending'
    const controller = new AbortController()
    const pending = signInWithKtIdentity(
      config,
      options({
        signal: controller.signal,
        onPrompt: () => controller.abort()
      })
    )
    await expect(pending).rejects.toThrow()
    expect(exchangeCount).toBe(0)
    expect(revokedDeviceIds).toEqual([])
  })

  it('revokes a newly issued device when its requested workspace is unavailable', async () => {
    await expect(
      signInWithKtIdentity(config, options({ preferredOrgId: 'ws-missing' }))
    ).rejects.toThrow('not a member')
    expect(revokedDeviceIds).toEqual(['device-1'])
  })

  it('rejects a public cleartext verification link before opening the browser', async () => {
    verificationUrl = 'http://identity.example.test/approve'
    let prompted = false
    await expect(
      signInWithKtIdentity(
        config,
        options({
          onPrompt: () => {
            prompted = true
          }
        })
      )
    ).rejects.toThrow('invalid_kt_identity_verification_url')
    expect(prompted).toBe(false)
    expect(exchangeCount).toBe(0)
  })

  it('refreshes an expired access token before revoking the bound device', async () => {
    const session = await signInWithKtIdentity(config, options())
    rejectInitialRevocation = true
    await revokeKtIdentitySession(config, session)
    expect(revocationAccessTokens).toEqual(['Bearer access-1', 'Bearer access-refreshed'])
    expect(revokedDeviceIds).toEqual(['device-1'])
  })
})
