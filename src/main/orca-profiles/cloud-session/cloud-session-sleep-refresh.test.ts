import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { z } from 'zod'
import { initializeActiveTeamProfile } from '../cloud-auth/active-team-capabilities'
import { refreshCurrentOrcaProfileAuth } from '../cloud-auth/profile-cloud-capability-refresh'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { scheduleTeamPolicyRefresh } from '../cloud-auth/team-policy-refresh'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { publishSystemResume, publishSystemSuspend } from '../../power/system-power-lifecycle'
import { readRelayAuthContext } from '../../runtime/mobile-cloud-relay/authentication/relay-auth-context'
import { RelayAuthCoordinator } from '../../runtime/mobile-cloud-relay/authentication/relay-auth-coordinator'
import { RelaySessionBroker } from '../../runtime/mobile-cloud-relay/session-lifecycle/relay-session-broker'
import { RelayWallClockTimer } from '../../runtime/mobile-cloud-relay/session-lifecycle/relay-wall-clock-timer'
import type { MobileSocketWiring } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { ConnectorPollClient } from '../../connector-cloud/connector-poll-client'
import { desktopConnectorTokenMint } from '../../connector-cloud/connector-token-mint'
import { ConnectorAccountTransport } from '../../connector-cloud/connector-transport'
import { ConnectorTurnEvents } from '../../connector-cloud/connector-turn-events'
import { ConnectorWakeChannel } from '../../connector-cloud/connector-wake-channel'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { readCloudSession, signInCloudSession } from './profile-cloud-session-owner'
import {
  readFreshOrcaCloudSession,
  runWithFreshOrcaCloudSession
} from './profile-cloud-session-refresh'
import { forgetAmbiguousRefreshAttempt } from './profile-cloud-refresh-replay-guard'
import { orcaCloudSessionKey } from './profile-cloud-session-store'
import {
  LocalStatefulCloudServer,
  SLEEP_FIXTURE_USER
} from './local-stateful-cloud-server.test-fixture'

const EXPIRED_AT = 1_000

class FakeRelayControlSocket extends EventEmitter {
  readyState = 1
  readonly sent: string[] = []
  constructor() {
    super()
    queueMicrotask(() => this.emit('open'))
  }
  send(data: string): void {
    this.sent.push(data)
    const parsed: unknown = JSON.parse(data)
    if (parsed && typeof parsed === 'object' && 'type' in parsed && parsed.type === 'host-hello') {
      queueMicrotask(() =>
        this.emit(
          'message',
          Buffer.from(
            JSON.stringify({
              type: 'host-hello-ack',
              v: 1,
              generation: 1,
              controlResumeSecret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
              // ast-grep-ignore: test-no-wall-clock -- fake host-hello-ack lease expiry must stay within Node's 32-bit setTimeout range relative to live clock
              leaseExpiresAt: Date.now() + 300_000,
              activeConnIds: [],
              pendingConns: []
            })
          ),
          false
        )
      )
    }
  }
  ping(): void {}
  close(): void {
    this.readyState = 3
    this.emit('close', 1000)
  }
  terminate(): void {
    this.readyState = 3
    this.emit('close', 1006)
  }
}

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

  it('defers all proactive refresh callers while suspended and recovers relay, connector polling, and wake channel with a single coalesced /refresh on wake', async () => {
    const authConfig = server.authConfig()
    const { profileId } = seedSignedInProfile(userDataPath, EXPIRED_AT)
    const keypair = {
      publicKey: nacl.box.keyPair().publicKey,
      secretKey: nacl.box.keyPair().secretKey,
      publicKeyB64: ''
    }

    const mint = desktopConnectorTokenMint(authConfig, userDataPath, SLEEP_FIXTURE_USER.userId)
    const transport = new ConnectorAccountTransport(server.baseUrl, mint)
    const seamFixture = fakeSeam()
    cleanups.push(() => seamFixture.disable())
    const events = new ConnectorTurnEvents(userDataPath, SLEEP_FIXTURE_USER.userId)
    const pollClient = new ConnectorPollClient({
      transport,
      events,
      seam: seamFixture.seam,
      machine: fakeMachine(() => seamFixture)
    })
    cleanups.push(() => pollClient.stop())

    publishSystemSuspend()

    let wallClockFired = 0
    const wallTimer = new RelayWallClockTimer()
    wallTimer.schedule(10, () => {
      wallClockFired++
    })
    cleanups.push(() => wallTimer.cancel())

    const relayStatuses: string[] = []
    const coordinator = new RelayAuthCoordinator({
      readContext: () => readRelayAuthContext(authConfig, userDataPath),
      hasDemand: () => true,
      openBroker: ({ context, isCurrent, refreshAccessToken }) =>
        RelaySessionBroker.connect({
          authConfig,
          accessToken: context.accessToken,
          identity: context.identity,
          keypair,
          appVersion: '1.0.0',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: control socket handshake only invokes attachTransport/prepareEarlyRelayE2EE.
          mobileSocketWiring: {
            attachTransport: () => () => {},
            prepareEarlyRelayE2EE: () => {}
          } as unknown as MobileSocketWiring,
          isCurrent,
          refreshAccessToken,
          onStatus: (status) => relayStatuses.push(status),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake WS implements the EventEmitter surface used by RelayControlClient.
          createControlSocket: () => new FakeRelayControlSocket() as unknown as WebSocket
        }),
      onStatus: (status) => relayStatuses.push(status)
    })
    cleanups.push(() => coordinator.stop())

    const stopPolicy = scheduleTeamPolicyRefresh({
      refreshAuth: () => refreshCurrentOrcaProfileAuth(userDataPath)
    })
    cleanups.push(stopPolicy)

    let wakeSocketDials = 0
    const wakeChannel = new ConnectorWakeChannel({
      token: (renew) => transport.wakeToken(renew),
      random: () => 0.5,
      socketFactory: () => {
        wakeSocketDials++
        const sock = Object.assign(new EventEmitter(), {
          readyState: 1,
          close: () => {},
          terminate: () => {}
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: socket stub records dial attempts without opening real TLS sockets.
        return sock as unknown as WebSocket
      }
    })
    cleanups.push(() => wakeChannel.stop())
    wakeChannel.offer({ wakeUrl: 'wss://wake.example.test/v1' })

    coordinator.ensureLive()
    coordinator.reconcile(true)
    const mintWhileAsleep = await mint({ background: true })
    // ast-grep-ignore: test-no-real-time-wait -- confirms zero proactive timers fire during a brief real-clock sleep window
    await new Promise((resolveWait) => setTimeout(resolveWait, 40))

    expect(mintWhileAsleep.ok).toBe(false)
    expect(wallClockFired).toBe(0)
    expect(wakeSocketDials).toBe(0)
    expect(server.refreshLog).toHaveLength(0)
    expect(server.relayTokenCount).toBe(0)
    expect(server.connectorTokenCount).toBe(0)
    expect(server.capabilitiesRefreshCount).toBe(0)
    const readinessWhileAsleep = coordinator.readiness()
    expect(readinessWhileAsleep.ready).toBe(false)
    if (!readinessWhileAsleep.ready) {
      expect(readinessWhileAsleep.retryAt).toBeNull()
    }
    const storedBeforeWake = readCloudSession(profileId, userDataPath)
    expect(storedBeforeWake.status).toBe('found')
    if (storedBeforeWake.status === 'found') {
      expect(storedBeforeWake.session.refreshToken).toBe('rt_gen_1')
    }

    pollClient.start()
    await pollClient.helloTaken()
    // Setup hello ran in foreground while suspended, but idle polling remains gated until wake.
    // ast-grep-ignore: test-no-real-time-wait -- confirms idle poll loop stays paused after setup hello while suspended
    await new Promise((resolveWait) => setTimeout(resolveWait, 40))
    expect(server.connectorPollCount).toBe(0)
    expect(server.refreshLog).toHaveLength(1)

    // Re-expire access token to verify wake coalesces relay + wake channel + connector polling into one /refresh.
    seedSignedInProfile(userDataPath, EXPIRED_AT, 'rt_gen_2', 'at_expired_before_wake')
    publishSystemResume()

    await vi.waitFor(
      () => {
        expect(coordinator.readiness().ready).toBe(true)
        expect(server.connectorPollCount).toBeGreaterThanOrEqual(1)
        expect(wakeSocketDials).toBeGreaterThanOrEqual(1)
        expect(wallClockFired).toBe(1)
      },
      { timeout: 5_000 }
    )

    // Policy keeps its normal timer without an extra wake fetch.
    expect(server.capabilitiesRefreshCount).toBe(0)
    expect(server.refreshLog).toHaveLength(2)
    expect(server.refreshLog[1]).toMatchObject({
      presented: 'rt_gen_2',
      status: 200,
      outcome: 'rotated',
      issued: 'rt_gen_3'
    })
    expect(server.familyEndedReason).toBeNull()
    const storedAfterWake = readCloudSession(profileId, userDataPath)
    expect(storedAfterWake.status).toBe('found')
    if (storedAfterWake.status === 'found') {
      expect(storedAfterWake.session.refreshToken).toBe('rt_gen_3')
    }
  })

  it('keeps user-initiated and on-demand calls ungated while suspended', async () => {
    const authConfig = server.authConfig()
    seedSignedInProfile(userDataPath, EXPIRED_AT)
    publishSystemSuspend()

    const active = ensureActiveOrcaProfile(userDataPath)
    const op = await runWithFreshOrcaCloudSession(
      authConfig,
      active,
      userDataPath,
      async (session) => session.accessToken
    )
    expect(op.status).toBe('ok')
    expect(server.refreshLog).toHaveLength(1)

    const mint = desktopConnectorTokenMint(authConfig, userDataPath, SLEEP_FIXTURE_USER.userId)
    const transport = new ConnectorAccountTransport(server.baseUrl, mint)
    const action = await transport.call('/v1/user-action', {}, z.object({ ok: z.literal(true) }))
    expect(action).toEqual({ ok: true, value: { ok: true } })
    expect(server.userActionCount).toBe(1)

    let readCount = 0
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => {
        readCount++
        return readRelayAuthContext(authConfig, userDataPath)
      },
      hasDemand: () => false,
      openBroker: () => new Promise(() => {}),
      onStatus: () => {}
    })
    cleanups.push(() => coordinator.stop())
    coordinator.reconcile()
    await vi.waitFor(() => expect(readCount).toBe(1))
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
})
