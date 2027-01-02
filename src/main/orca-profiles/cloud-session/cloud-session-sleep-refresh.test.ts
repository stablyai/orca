import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeActiveTeamProfile } from '../cloud-auth/active-team-capabilities'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { setThisComputerKey, tellComputerKey } from '../../phone-account-access/this-computer-key'
import { publishSystemResume, publishSystemSuspend } from '../../power/system-power-lifecycle'
import {
  connectorAccountCloudCall,
  desktopConnectorTokenMint
} from '../../connector-cloud/connector-token-mint'
import { readRelayAuthContext } from '../../runtime/mobile-cloud-relay/authentication/relay-auth-context'
import { exchangeWithAccessTokenRetry } from '../../runtime/mobile-cloud-relay/session-lifecycle/relay-renewal-origin'
import { DesktopRelayService } from '../../runtime/mobile-cloud-relay/desktop-relay-service'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { readCloudSession, signInCloudSession } from './profile-cloud-session-owner'
import { readFreshOrcaCloudSession } from './profile-cloud-session-refresh'
import { forgetAmbiguousRefreshAttempt } from './profile-cloud-refresh-replay-guard'
import { orcaCloudSessionKey } from './profile-cloud-session-store'
import {
  LocalStatefulCloudServer,
  SLEEP_FIXTURE_USER
} from './local-stateful-cloud-server.test-fixture'

const EXPIRED_AT = 1_000

function seedSignedInProfile(
  userDataPath: string,
  expiresAt: number,
  refreshToken = 'rt_gen_1',
  accessToken = 'at_gen_1'
): { profileId: string } {
  const active = ensureActiveOrcaProfile(userDataPath)
  const capabilities = {
    flags: { 'relay.use': true, team_settings: true },
    teamPolicy: { orgIds: ['org_sleep_01'] },
    refreshedAt: expiresAt - 3_600_000
  }
  signInCloudSession(active.profile.id, userDataPath, {
    accessToken,
    refreshToken,
    expiresAt,
    cloud: SLEEP_FIXTURE_USER,
    organizations: [{ orgId: 'org_sleep_01', name: 'Sleep Test Org', role: 'member' }],
    capabilities,
    wakeToken: { token: 'wake_tok_1', expiresAt }
  })
  linkOrcaProfileToCloud(active.profile.id, SLEEP_FIXTURE_USER, userDataPath, capabilities)
  const linked = ensureActiveOrcaProfile(userDataPath)
  const stored = readCloudSession(linked.profile.id, userDataPath)
  initializeActiveTeamProfile(
    userDataPath,
    linked.profile
  )(stored.status === 'found' ? stored.session : undefined)
  return { profileId: linked.profile.id }
}

describe('cloud session sleep/wake refresh invariants (real wiring)', () => {
  let server: LocalStatefulCloudServer
  let userDataPath: string
  let savedAllowPlaintext: string | undefined
  let savedApiUrl: string | undefined
  let savedClientId: string | undefined
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(async () => {
    savedAllowPlaintext = process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION
    savedApiUrl = process.env.ORCA_CLOUD_API_URL
    savedClientId = process.env.ORCA_CLOUD_CLIENT_ID
    process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = '1'
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-sleep-refresh-'))
    server = new LocalStatefulCloudServer()
    await server.start()
    process.env.ORCA_CLOUD_API_URL = server.baseUrl
    process.env.ORCA_CLOUD_CLIENT_ID = 'orca-desktop'
    publishSystemResume()
  })

  afterEach(async () => {
    publishSystemResume()
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    if (savedAllowPlaintext === undefined) {
      delete process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION
    } else {
      process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = savedAllowPlaintext
    }
    if (savedApiUrl === undefined) {
      delete process.env.ORCA_CLOUD_API_URL
    } else {
      process.env.ORCA_CLOUD_API_URL = savedApiUrl
    }
    if (savedClientId === undefined) {
      delete process.env.ORCA_CLOUD_CLIENT_ID
    } else {
      process.env.ORCA_CLOUD_CLIENT_ID = savedClientId
    }
    vi.useRealTimers()
  })

  it('tells this computer’s key once, without waiting for the hourly refresh', async () => {
    // ast-grep-ignore: test-no-wall-clock -- compared against the live clock of the local HTTP server
    seedSignedInProfile(userDataPath, Date.now() + 3_600_000)
    setThisComputerKey('key-1')
    cleanups.push(() => setThisComputerKey(null))
    const active = ensureActiveOrcaProfile(userDataPath)
    const call = connectorAccountCloudCall(server.authConfig(), userDataPath)
    await tellComputerKey(call)
    await tellComputerKey(call)
    expect(server.toldComputerKeys).toEqual(['key-1'])
    // Kept with the sign-in, or every register would spend a refresh token.
    expect(readCloudSession(active.profile.id, userDataPath)).toMatchObject({
      session: { refreshToken: 'rt_gen_2', computerKey: 'key-1' }
    })
  })

  it('renews no sign-in whose service knows the key, and forgets that at no early renewal', async () => {
    const { profileId } = seedSignedInProfile(userDataPath, EXPIRED_AT)
    const stored = () => readCloudSession(profileId, userDataPath)
    const seeded = stored()
    if (seeded.status !== 'found') {
      throw new Error('no session')
    }
    signInCloudSession(profileId, userDataPath, {
      ...seeded.session,
      cloud: SLEEP_FIXTURE_USER,
      computerKey: 'key-1'
    })
    cleanups.push(() => setThisComputerKey(null))
    const call = connectorAccountCloudCall(server.authConfig(), userDataPath)
    setThisComputerKey('key-1')
    // It has run out, and only a real call may renew it.
    await tellComputerKey(call)
    expect(server.toldComputerKeys).toEqual([])
    // At a start the pairing key can load later than this.
    setThisComputerKey(null)
    const active = ensureActiveOrcaProfile(userDataPath)
    await readFreshOrcaCloudSession(server.authConfig(), active, userDataPath)
    expect(stored()).toMatchObject({ session: { refreshToken: 'rt_gen_2', computerKey: 'key-1' } })
    setThisComputerKey('key-after-reset')
    await tellComputerKey(call)
    expect(server.toldComputerKeys).toEqual([undefined, 'key-after-reset'])
    expect(stored()).toMatchObject({ session: { computerKey: 'key-after-reset' } })
  })

  // Exercises the real 10 s AMBIGUOUS_REFRESH_REPLAY_DELAY_MS grace replay against a local HTTP server.
  it('recovers cleanly with zero revocation when a 200 OK refresh response is lost right before sleep', async () => {
    const authConfig = server.authConfig()
    // ast-grep-ignore: test-no-wall-clock -- server issues real expiresAt compared against live wall clock during HTTP refresh
    let virtualNow = Date.now()
    server.nowMs = () => virtualNow
    const { profileId } = seedSignedInProfile(userDataPath, EXPIRED_AT)
    const sessionKey = orcaCloudSessionKey(profileId, userDataPath)

    server.dropNextRefreshAfter200 = true
    const active = ensureActiveOrcaProfile(userDataPath)

    const firstRefresh = await readFreshOrcaCloudSession(authConfig, active, userDataPath)
    expect(firstRefresh.status).toBe('found')
    if (firstRefresh.status === 'found') {
      expect(firstRefresh.session.refreshToken).toBe('rt_gen_2')
    }
    expect(server.refreshLog[0]).toMatchObject({
      presented: 'rt_gen_1',
      outcome: 'rotated-dropped-after-commit',
      issued: 'rt_gen_2'
    })
    expect(server.refreshLog[1]).toMatchObject({
      presented: 'rt_gen_1',
      status: 200,
      outcome: 'grace-replay',
      issued: 'rt_gen_2'
    })
    expect(server.familyEndedReason).toBeNull()

    const dropRes = await fetch(authConfig.refreshEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: 'rt_gen_2' })
    })
    expect(dropRes.status).toBe(200)
    seedSignedInProfile(userDataPath, virtualNow - 1_000, 'rt_gen_2', 'at_stale')
    forgetAmbiguousRefreshAttempt(sessionKey)
    publishSystemSuspend()
    virtualNow += 15 * 60_000
    const countBeforeWake = server.refreshLog.length
    publishSystemResume()

    const afterSleep = await readFreshOrcaCloudSession(
      authConfig,
      ensureActiveOrcaProfile(userDataPath),
      userDataPath
    )
    expect(afterSleep.status).toBe('found')
    if (afterSleep.status === 'found') {
      expect(afterSleep.session.refreshToken).toBe('rt_gen_3')
    }
    expect(server.refreshLog[countBeforeWake]).toMatchObject({
      presented: 'rt_gen_2',
      status: 200,
      outcome: 'reissued-unused-child',
      issued: 'rt_gen_3'
    })
    expect(server.familyEndedReason).toBeNull()
    expect(
      ensureActiveOrcaProfile(userDataPath).profile.cloud?.unexpectedSignoutEventId
    ).toBeUndefined()
  }, 20_000)

  it('produces zero 401 reused sign-outs on a pre-#1697 strict-grace server across sleep and wake', async () => {
    server.strictPre1697Grace = true
    const authConfig = server.authConfig()
    seedSignedInProfile(userDataPath, EXPIRED_AT)

    publishSystemSuspend()
    const mint = desktopConnectorTokenMint(authConfig, userDataPath, SLEEP_FIXTURE_USER.userId)
    expect((await mint({ background: true })).ok).toBe(false)
    expect(server.refreshLog).toHaveLength(0)

    publishSystemResume()
    const fresh = await readFreshOrcaCloudSession(
      authConfig,
      ensureActiveOrcaProfile(userDataPath),
      userDataPath
    )
    expect(fresh.status).toBe('found')
    if (fresh.status === 'found') {
      expect(fresh.session.refreshToken).toBe('rt_gen_2')
    }
    expect(server.familyEndedReason).toBeNull()
    expect(server.refreshLog.filter((e) => e.status === 401)).toHaveLength(0)
  })

  // A slow clock calls the expired access token fresh, so only the server's 401 can renew it. A
  // second rotation of the same refresh token would end the sign-in as reuse.
  it('rotates once for concurrent relay-token 401s on a slow clock, and never loops on a second 401', async () => {
    const authConfig = server.authConfig()
    // ast-grep-ignore: test-no-wall-clock -- the session codec compares expiresAt with the live clock
    seedSignedInProfile(userDataPath, Date.now() + 20 * 60_000)
    const exchange = (accessToken: string) =>
      exchangeWithAccessTokenRetry(
        {
          endpoint: authConfig.relayTokenEndpoint,
          accessToken,
          keypair: {
            publicKey: new Uint8Array(32),
            secretKey: new Uint8Array(32),
            publicKeyB64: ''
          },
          fetch
        },
        async (rejected) => ({
          accessToken:
            (await readRelayAuthContext(authConfig, userDataPath, rejected))?.accessToken ?? null
        })
      )

    const authorizations = await Promise.all(['at_gen_1', 'at_gen_1', 'at_gen_1'].map(exchange))
    expect(authorizations.map(({ relayToken }) => relayToken).sort()).toEqual([
      'relay_jwt_1',
      'relay_jwt_2',
      'relay_jwt_3'
    ])
    expect(server.refreshLog).toHaveLength(1)

    // The auth server now refuses every access token.
    server.nowMs = () => Number.MAX_SAFE_INTEGER
    const current = await readRelayAuthContext(authConfig, userDataPath)
    const refused = exchange(current!.accessToken)
    await expect(refused).rejects.toMatchObject({ statusCode: 401 })
    expect(server.refreshLog).toHaveLength(1)
    expect(server.familyEndedReason).toBeNull()
  })

  // The service drops nothing on the way: otherwise a slow clock keeps presenting the token the
  // auth server refused, and the computer stays off the relay until its own clock expires it.
  it('gets the desktop relay service past a refused access token', async () => {
    // ast-grep-ignore: test-no-wall-clock -- the session codec compares expiresAt with the live clock
    seedSignedInProfile(userDataPath, Date.now() + 20 * 60_000)
    const service = new DesktopRelayService({
      authConfig: server.authConfig(),
      userDataPath,
      appVersion: '1.0.0',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the service reads before a control opens.
      runtimeRpc: {
        getE2EEKeypair: () => ({
          publicKey: new Uint8Array(32),
          secretKey: new Uint8Array(32),
          publicKeyB64: ''
        }),
        getMobileSocketWiring: () => ({}),
        getRelayRevokeOutbox: () => ({
          dropLeftovers: () => {},
          pendingFor: () => [],
          pending: () => []
        }),
        getDeviceRegistry: () => ({ listDevices: () => [] }),
        getBotShareDevices: () => null
      } as unknown as OrcaRuntimeRpcServer,
      onStatus: () => {}
    })
    cleanups.push(() => service.stop())
    // No relay answers here, so pairing itself fails; only the token exchange is under test.
    void service.createPairingRelay('phone').catch(() => {})
    await vi.waitFor(() => expect(server.relayTokenCount).toBeGreaterThan(0), { timeout: 5_000 })
    expect(server.refreshLog).toHaveLength(1)
  })
})
