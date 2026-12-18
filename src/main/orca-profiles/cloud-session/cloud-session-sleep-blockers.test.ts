import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import {
  CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE,
  CONNECTOR_PATHS
} from '../../../shared/connectors/connector-cloud-contract'
import { initializeActiveTeamProfile } from '../cloud-auth/active-team-capabilities'
import { getOrcaProfileAuthStatusFromProfile } from '../cloud-auth/profile-cloud-auth-status'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { scheduleTeamPolicyRefresh } from '../cloud-auth/team-policy-refresh'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import {
  onSystemResume,
  publishSystemResume,
  publishSystemSuspend
} from '../../power/system-power-lifecycle'
import { ConnectorPollClient } from '../../connector-cloud/connector-poll-client'
import { ConnectorPollBackoff } from '../../connector-cloud/connector-poll-control'
import { desktopConnectorTokenMint } from '../../connector-cloud/connector-token-mint'
import { ConnectorAccountTransport } from '../../connector-cloud/connector-transport'
import { ConnectorTurnEvents } from '../../connector-cloud/connector-turn-events'
import { ConnectorWakeChannel } from '../../connector-cloud/connector-wake-channel'
import {
  FAKE_BOT,
  fakeMachine,
  fakeSeam
} from '../../connector-cloud/fake-connector-seam.test-fixture'
import { RelayAuthCoordinator } from '../../runtime/mobile-cloud-relay/authentication/relay-auth-coordinator'
import { RelayHttpError } from '../../runtime/mobile-cloud-relay/director/relay-http-client'
import { RelaySessionBroker } from '../../runtime/mobile-cloud-relay/session-lifecycle/relay-session-broker'
import type { MobileSocketWiring } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { readCloudSession, signInCloudSession } from './profile-cloud-session-owner'
import {
  LocalStatefulCloudServer,
  SLEEP_FIXTURE_USER
} from './local-stateful-cloud-server.test-fixture'

const EXPIRED_AT = 1_000

const CAPS = {
  flags: { 'relay.use': true, team_settings: true },
  teamPolicy: { orgIds: ['org_blocker_01'] },
  refreshedAt: 1_700_000_000_000
}

function seedProfile(userDataPath: string, expiresAt: number, refreshToken = 'rt_gen_1') {
  const active = ensureActiveOrcaProfile(userDataPath)
  signInCloudSession(active.profile.id, userDataPath, {
    accessToken: 'at_gen_1',
    refreshToken,
    expiresAt,
    cloud: SLEEP_FIXTURE_USER,
    organizations: [{ orgId: 'org_blocker_01', name: 'Blocker Test Org', role: 'member' }],
    capabilities: CAPS,
    wakeToken: { token: 'wake_blocker_1', expiresAt }
  })
  linkOrcaProfileToCloud(active.profile.id, SLEEP_FIXTURE_USER, userDataPath, CAPS)
  return ensureActiveOrcaProfile(userDataPath)
}

function createFakeBrokerControlSocket(): WebSocket {
  const sock = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(data: string) {
      const parsed: unknown = JSON.parse(data)
      if (
        parsed &&
        typeof parsed === 'object' &&
        'type' in parsed &&
        parsed.type === 'host-hello'
      ) {
        queueMicrotask(() =>
          sock.emit(
            'message',
            Buffer.from(
              JSON.stringify({
                type: 'host-hello-ack',
                v: 1,
                generation: 1,
                controlResumeSecret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                leaseExpiresAt: Date.now() + 300_000,
                activeConnIds: [],
                pendingConns: []
              })
            ),
            false
          )
        )
      }
    },
    ping: () => {
      queueMicrotask(() => sock.emit('pong'))
    },
    close: () => {
      sock.readyState = 3
      sock.emit('close', 1000)
    },
    terminate: () => {
      sock.readyState = 3
      sock.emit('close', 1006)
    }
  })
  queueMicrotask(() => sock.emit('open'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub socket implements EventEmitter methods used by RelayControlClient.
  return sock as unknown as WebSocket
}

describe('PR #70736 sleep-gate regression proofs', () => {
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
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-sleep-blockers-'))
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

  it('sends foreground connector hello for helloTaken and sayChanged while suspended without unblocking background polls', async () => {
    const authConfig = server.authConfig()
    seedProfile(userDataPath, EXPIRED_AT)
    publishSystemSuspend()

    const mint = desktopConnectorTokenMint(authConfig, userDataPath, SLEEP_FIXTURE_USER.userId)
    const transport = new ConnectorAccountTransport(server.baseUrl, mint)
    const seamFixture = fakeSeam()
    cleanups.push(() => seamFixture.disable())
    const events = new ConnectorTurnEvents(userDataPath, SLEEP_FIXTURE_USER.userId)
    const machine = fakeMachine(() => seamFixture)
    const pollClient = new ConnectorPollClient({
      transport,
      events,
      seam: seamFixture.seam,
      machine
    })
    cleanups.push(() => pollClient.stop())
    pollClient.start()

    const startedAt = performance.now()
    await pollClient.helloTaken()
    expect(performance.now() - startedAt).toBeLessThan(3_000)
    expect(server.connectorHelloCount).toBe(1)
    expect(server.connectorTokenCount).toBe(1)

    // ast-grep-ignore: test-no-real-time-wait -- confirms idle poll loop remains gated while suspended
    await new Promise((r) => setTimeout(r, 60))
    expect(server.connectorPollCount).toBe(0)

    machine.botList = [{ ...FAKE_BOT, id: 'bot_setup_0', name: 'Setup Bot 0' }]
    pollClient.sayChanged()
    await vi.waitFor(() => expect(server.connectorHelloCount).toBe(2), { timeout: 2_000 })
    expect(server.connectorPollCount).toBe(0)
  })

  it('preserves server Retry-After floors across suspend and resume for relay, connector poll backoff, and connector wake channel', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })

    // 1. RelayAuthCoordinator: 429 with Retry-After 60s before sleep must not fire early on resume.
    let relayAttempts = 0
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => ({
        identity: { userId: 'u_floor', profileId: 'p_floor', organizationId: 'o_floor' },
        accessToken: 'at_floor',
        relayEntitled: true
      }),
      openBroker: async () => {
        relayAttempts++
        if (relayAttempts === 1) {
          throw new RelayHttpError('token-exchange', 429, 60_000)
        }
        return {
          endpoint: { cellUrl: 'https://cell.example.test' },
          isLive: () => true,
          closeNow: () => {}
        }
      },
      onStatus: () => {},
      random: () => 0.9
    })
    cleanups.push(() => coordinator.stop())
    coordinator.reconcile()
    await vi.advanceTimersByTimeAsync(1)
    expect(relayAttempts).toBe(1)

    await vi.advanceTimersByTimeAsync(1_000)
    publishSystemSuspend()
    await vi.advanceTimersByTimeAsync(2_000)
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(relayAttempts).toBe(1)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(relayAttempts).toBe(2)

    // 2. ConnectorPollBackoff: 429 with Retry-After 60s must not cut early on resume.
    const backoff = new ConnectorPollBackoff()
    const ac = new AbortController()
    cleanups.push(() => {
      ac.abort()
      backoff.stop()
    })
    backoff.attachResume(ac.signal, () => {})
    let backoffDone = false
    const waitPromise = backoff
      .wait(
        {
          ok: false,
          status: 429,
          error: 'rate_limited',
          reason: 'rate_limited',
          retryAfterMs: 60_000
        },
        () => 0.5,
        ac.signal
      )
      .then(() => {
        backoffDone = true
      })
    await vi.advanceTimersByTimeAsync(1_000)
    publishSystemSuspend()
    await vi.advanceTimersByTimeAsync(2_000)
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(backoffDone).toBe(false)
    await vi.advanceTimersByTimeAsync(8_000)
    await waitPromise
    expect(backoffDone).toBe(true)

    // 3. ConnectorWakeChannel: retryAfterMs 60s (including arrival during sleep) must not redial early on resume.
    let dials = 0
    const sockets: EventEmitter[] = []
    const channel = new ConnectorWakeChannel({
      token: async () => ({ token: 'wt_floor' }),
      random: () => 0.5,
      socketFactory: () => {
        dials++
        const emitter = new EventEmitter()
        const sock = Object.assign(emitter, {
          readyState: 1,
          close: () => emitter.emit('close', 1000),
          terminate: () => emitter.emit('close', 1006)
        })
        sockets.push(sock)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub socket only emits upgrade/close events in test.
        return sock as unknown as WebSocket
      }
    })
    cleanups.push(() => channel.stop())
    channel.offer({ wakeUrl: 'wss://wake.example.test/v1' })
    await vi.advanceTimersByTimeAsync(1)
    expect(dials).toBe(1)
    publishSystemSuspend()
    sockets[0].emit(
      'unexpected-response',
      {},
      { statusCode: 429, headers: { 'retry-after': '60' } }
    )
    await vi.advanceTimersByTimeAsync(2_000)
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(dials).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(dials).toBe(2)
  })

  it('honors a relay 429 Retry-After received during suspend on wake even when an earlier ensureLive listener runs first, preserves the retry identity fence, and wakes dead brokers', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })

    // Register ensureLive on resume BEFORE coordinator construction (reproduces Codex R2 Blocker 5).
    let coordinator: RelayAuthCoordinator | null = null
    cleanups.push(onSystemResume(() => coordinator?.ensureLive()))

    let attempts = 0
    let rejectFirstOpen: ((error: unknown) => void) | null = null
    let currentUserId = 'u_r2_floor'
    let brokerLive = true
    coordinator = new RelayAuthCoordinator({
      readContext: async () => ({
        identity: { userId: currentUserId, profileId: 'p_r2_floor', organizationId: 'o_r2_floor' },
        accessToken: 'at_r2_floor',
        relayEntitled: true
      }),
      openBroker: async () => {
        attempts++
        if (attempts === 1) {
          return await new Promise((_, reject) => {
            rejectFirstOpen = reject
          })
        }
        brokerLive = true
        return {
          endpoint: { cellUrl: 'https://cell.example.test' },
          isLive: () => brokerLive,
          isRecovering: () => false,
          closeNow: () => {}
        }
      },
      onStatus: () => {},
      random: () => 0.5
    })
    cleanups.push(() => coordinator?.stop())

    coordinator.reconcile(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(attempts).toBe(1)
    expect(rejectFirstOpen).not.toBeNull()

    // Suspend while open is in flight, then fail with 429 Retry-After: 60s.
    publishSystemSuspend()
    rejectFirstOpen!(new RelayHttpError('token-exchange', 429, 60_000))
    await vi.advanceTimersByTimeAsync(100)

    // Resume 100 ms later: earlier ensureLive listener + suspend gate must BOTH honor the 60s floor.
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(attempts).toBe(1)

    // After the 60s floor elapses, the deferred wake retry runs and succeeds.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(attempts).toBe(2)
    expect(coordinator.readiness().ready).toBe(true)

    // Dead non-recovering broker is also woken by RelaySuspendGate on resume without a separate startup listener.
    brokerLive = false
    publishSystemSuspend()
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(10)
    expect(attempts).toBe(3)
    expect(coordinator.readiness().ready).toBe(true)

    // Identity fence is preserved across a suspend-deferred retry.
    let rejectFencedOpen: ((error: unknown) => void) | null = null
    let fencedAttempts = 0
    const fencedCoordinator = new RelayAuthCoordinator({
      readContext: async () => ({
        identity: { userId: currentUserId, profileId: 'p_r2_floor', organizationId: 'o_r2_floor' },
        accessToken: 'at_r2_floor',
        relayEntitled: true
      }),
      openBroker: async () => {
        fencedAttempts++
        if (fencedAttempts === 1) {
          return await new Promise((_, reject) => {
            rejectFencedOpen = reject
          })
        }
        return {
          endpoint: { cellUrl: 'https://cell.example.test' },
          isLive: () => true,
          closeNow: () => {}
        }
      },
      onStatus: () => {}
    })
    cleanups.push(() => fencedCoordinator.stop())
    fencedCoordinator.reconcile(true)
    await vi.advanceTimersByTimeAsync(1)
    publishSystemSuspend()
    rejectFencedOpen!(new RelayHttpError('token-exchange', 429, 5_000))
    await vi.advanceTimersByTimeAsync(10)
    currentUserId = 'u_r2_other'
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(fencedAttempts).toBe(1)
    const fencedState = fencedCoordinator.readiness()
    expect(fencedState.ready).toBe(false)
    if (!fencedState.ready) {
      expect(fencedState.reason).toBe('identity_changed')
    }
  })

  it('preserves foreground pairing retry while suspended when a readiness waiter is active, while deferring unattended background retries', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    publishSystemSuspend()

    let fgAttempts = 0
    const fgCoordinator = new RelayAuthCoordinator({
      readContext: async () => ({
        identity: { userId: 'u_pair', profileId: 'p_pair', organizationId: 'o_pair' },
        accessToken: 'at_pair',
        relayEntitled: true
      }),
      openBroker: async () => {
        fgAttempts++
        if (fgAttempts === 1) {
          throw new Error('ECONNRESET')
        }
        return {
          endpoint: { cellUrl: 'https://cell.example.test' },
          isLive: () => true,
          closeNow: () => {}
        }
      },
      onStatus: () => {},
      random: () => 0.2
    })
    cleanups.push(() => fgCoordinator.stop())

    fgCoordinator.reconcile()
    const waitPromise = fgCoordinator.waitForReadiness(5_000)
    await vi.advanceTimersByTimeAsync(2_000)
    const readiness = await waitPromise
    expect(readiness.ready).toBe(true)
    expect(fgAttempts).toBe(2)

    // Unattended background reconcile stays deferred while suspended.
    let bgAttempts = 0
    const bgCoordinator = new RelayAuthCoordinator({
      readContext: async () => {
        bgAttempts++
        return null
      },
      openBroker: () => new Promise(() => {}),
      onStatus: () => {}
    })
    cleanups.push(() => bgCoordinator.stop())
    bgCoordinator.reconcile(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(bgAttempts).toBe(0)
  })

  // Round 3 Item 1 (Codex R3 Blocker 1)
  it('skips scheduled team-policy refresh while suspended and preserves its normal timer without an extra wake fetch on resume', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const active = seedProfile(userDataPath, EXPIRED_AT)
    const stored = readCloudSession(active.profile.id, userDataPath)
    initializeActiveTeamProfile(
      userDataPath,
      active.profile
    )(stored.status === 'found' ? stored.session : undefined)

    let refreshCount = 0
    const authStatus = getOrcaProfileAuthStatusFromProfile(active, userDataPath)
    const stopPolicy = scheduleTeamPolicyRefresh({
      refreshAuth: async () => {
        refreshCount++
        return { status: 'local', auth: authStatus }
      }
    })
    cleanups.push(stopPolicy)

    // First scheduled run is 15s; suspend at 5s and let the 15s tick fire while suspended.
    await vi.advanceTimersByTimeAsync(5_000)
    publishSystemSuspend()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(refreshCount).toBe(0)

    // Resume before the re-armed 15s tick: must NOT fire an extra wake fetch immediately.
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(refreshCount).toBe(0)

    // Runs at its normal scheduled deadline once awake.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(refreshCount).toBe(1)
  })

  // Round 3 Item 2 (Codex R3 Blockers 2 & 3)
  it('completes connector setup hello when suspend lands during beforeFirstHello and honors a 429 Retry-After across suspend and resume', async () => {
    const authConfig = server.authConfig()
    seedProfile(userDataPath, EXPIRED_AT)

    // Part A: suspend arrives while beforeFirstHello is pending (Codex R3 Blocker 2).
    const mint = desktopConnectorTokenMint(authConfig, userDataPath, SLEEP_FIXTURE_USER.userId)
    const transport = new ConnectorAccountTransport(server.baseUrl, mint)
    const seamFixture = fakeSeam()
    cleanups.push(() => seamFixture.disable())
    const events = new ConnectorTurnEvents(userDataPath, SLEEP_FIXTURE_USER.userId)
    const initHold = Promise.withResolvers<void>()
    let initEntered = false
    const baseMachine = fakeMachine(() => seamFixture)
    const pollClient = new ConnectorPollClient({
      transport,
      events,
      seam: seamFixture.seam,
      machine: {
        ...baseMachine,
        beforeFirstHello: () => {
          initEntered = true
          return initHold.promise
        }
      }
    })
    cleanups.push(() => pollClient.stop())

    pollClient.start()
    const taken = pollClient.helloTaken()
    await vi.waitFor(() => expect(initEntered).toBe(true))
    publishSystemSuspend()
    initHold.resolve()
    const startedAt = performance.now()
    await taken
    expect(performance.now() - startedAt).toBeLessThan(3_000)
    expect(server.connectorHelloCount).toBe(1)
    // ast-grep-ignore: test-no-real-time-wait -- confirms idle poll loop remains gated after setup hello while suspended
    await new Promise((r) => setTimeout(r, 60))
    expect(server.connectorPollCount).toBe(0)
    pollClient.stop()
    publishSystemResume()

    // Part B: 429 Retry-After returned to setup hello while suspended is honored after resume (Codex R3 Blocker 3).
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    publishSystemSuspend()
    let helloAttempts = 0
    const seamB = fakeSeam()
    cleanups.push(() => seamB.disable())
    const eventsB = new ConnectorTurnEvents(userDataPath, SLEEP_FIXTURE_USER.userId)
    const rateLimitedClient = new ConnectorPollClient({
      transport: {
        call: async () => {
          helloAttempts++
          return {
            ok: false,
            status: 429,
            error: 'rate_limited',
            reason: 'rate_limited',
            retryAfterMs: 60_000
          }
        }
      },
      events: eventsB,
      seam: seamB.seam,
      machine: fakeMachine(() => seamB)
    })
    cleanups.push(() => rateLimitedClient.stop())
    rateLimitedClient.start()
    void rateLimitedClient.helloTaken()
    await vi.advanceTimersByTimeAsync(10)
    expect(helloAttempts).toBe(1)

    await vi.advanceTimersByTimeAsync(100)
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(helloAttempts).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(helloAttempts).toBe(2)
  })

  // Round 3 Item 3 (Codex R3 Blocker 4) & Round 4 Fix (c) (relay-renewal-origin.ts:104)
  async function verifyBrokerRetryAfterAcrossSuspend(status: 429 | 503): Promise<void> {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const authConfig = server.authConfig()
    const kp = nacl.box.keyPair()
    const keypair = { publicKey: kp.publicKey, secretKey: kp.secretKey, publicKeyB64: '' }
    let relayTokenCalls = 0
    const fakeFetch: typeof globalThis.fetch = async (input) => {
      if (String(input).endsWith('/v1/desktop/auth/relay-token')) {
        relayTokenCalls++
        if (relayTokenCalls === 2) {
          publishSystemSuspend()
          return new Response(
            JSON.stringify({ error: status === 429 ? 'rate_limited' : 'service_unavailable' }),
            { status, headers: { 'content-type': 'application/json', 'retry-after': '60' } }
          )
        }
        return new Response(
          JSON.stringify({
            relayToken: `relay_jwt_${status}_${relayTokenCalls}`,
            expiresAt: Date.now() + (relayTokenCalls === 1 ? 90_500 : 300_000)
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({
          v: 1,
          cellUrl: server.baseUrl,
          assignmentEpoch: 1,
          lease: `lease_${status}`
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }

    const broker = await RelaySessionBroker.connect({
      authConfig,
      accessToken: `at_broker_${status}`,
      identity: { userId: `u_${status}`, profileId: `p_${status}`, organizationId: `o_${status}` },
      keypair,
      appVersion: '1.0.0',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake only invokes attachTransport/prepareEarlyRelayE2EE.
      mobileSocketWiring: {
        attachTransport: () => () => {},
        prepareEarlyRelayE2EE: () => {}
      } as unknown as MobileSocketWiring,
      isCurrent: () => true,
      refreshAccessToken: async () => ({ accessToken: `at_broker_${status}` }),
      onStatus: () => {},
      fetch: fakeFetch,
      now: () => Date.now(),
      random: () => 0.5,
      createControlSocket: createFakeBrokerControlSocket
    })
    cleanups.push(() => broker.closeNow())
    expect(relayTokenCalls).toBe(1)

    // Advance 1s so renewal fires (90.5s lease -> ~500ms delay) and receives Retry-After: 60 during suspend.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(relayTokenCalls).toBe(2)

    // Resume 200 ms later (~59.3s left on floor): renewal timer MUST honor the 60 s Retry-After floor.
    await vi.advanceTimersByTimeAsync(200)
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(relayTokenCalls).toBe(2)

    // After the 60 s floor elapses, renewal retries and succeeds.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(relayTokenCalls).toBe(3)
    expect(broker.isLive()).toBe(true)
  }

  function startStubPollClient(
    userId: string,
    call: ConstructorParameters<typeof ConnectorPollClient>[0]['transport']['call']
  ): ConnectorPollClient {
    const seamFixture = fakeSeam()
    cleanups.push(() => seamFixture.disable())
    const client = new ConnectorPollClient({
      transport: { call },
      events: new ConnectorTurnEvents(userDataPath, userId),
      seam: seamFixture.seam,
      machine: fakeMachine(() => seamFixture),
      random: () => 0.1
    })
    cleanups.push(() => client.stop())
    client.start()
    return client
  }

  it('preserves server Retry-After across suspend and resume on live RelaySessionBroker token renewal', async () => {
    await verifyBrokerRetryAfterAcrossSuspend(429)
  })

  // Round 3 Item 4 (Fable R3 Defect #1)
  it('clears the suspend gate on a foreground reconcile so a later resume does not publish offline after an org switch', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    let orgId = 'org_before_switch'
    const bgOpenHold = Promise.withResolvers<never>()
    let attempts = 0
    const statuses: string[] = []
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => ({
        identity: { userId: 'u_switch', profileId: 'p_switch', organizationId: orgId },
        accessToken: 'at_switch',
        relayEntitled: true
      }),
      openBroker: async () => {
        attempts++
        if (attempts === 1) {
          return await bgOpenHold.promise
        }
        return {
          endpoint: { cellUrl: 'https://cell.example.test' },
          isLive: () => true,
          closeNow: () => {}
        }
      },
      onStatus: (status) => statuses.push(status)
    })
    cleanups.push(() => coordinator.stop())

    // Background open starts awake under org_before_switch, then fails while suspended -> stores deferred state.
    coordinator.reconcile(true)
    await vi.advanceTimersByTimeAsync(1)
    publishSystemSuspend()
    bgOpenHold.reject(new Error('ECONNRESET'))
    await vi.advanceTimersByTimeAsync(10)

    // User switches org while flag is still suspended -> foreground reconcile clears gate and connects under org_after_switch.
    orgId = 'org_after_switch'
    statuses.length = 0
    coordinator.reconcile(false)
    await vi.advanceTimersByTimeAsync(10)
    expect(coordinator.readiness().ready).toBe(true)
    expect(statuses.at(-1)).toBe('registered')

    // Later resume must NOT run a stale wake reconcile fenced to org_before_switch or flip status to offline.
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(10)
    expect(statuses).not.toContain('offline')
    expect(coordinator.readiness().ready).toBe(true)
  })

  // Round 4 Fix (a): connector-poll-client.ts:156, :284 & Codex R4
  it('retries foreground setup hello on timed backoff while suspended, unblocks a later helloTaken, and honors Retry-After', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const failed503 = (retryAfterMs: number | null = null) => ({
      ok: false as const,
      status: 503,
      error: 'unavailable',
      reason: 'unavailable',
      retryAfterMs
    })
    const okHello = (rev: number, features: string[] = ['answer']) => ({
      v: 1,
      helloRev: rev,
      features
    })

    // Case 1: foreground helloTaken() active during failed first hello -> retries on timed backoff while still suspended.
    publishSystemSuspend()
    let attemptsA = 0
    const clientA = startStubPollClient('u_r4_a', async (path, _body, schema) =>
      path === CONNECTOR_PATHS.hello
        ? ++attemptsA === 1
          ? failed503()
          : { ok: true, value: schema.parse(okHello(attemptsA)) }
        : new Promise(() => {})
    )
    const takenA = clientA.helloTaken()
    await vi.advanceTimersByTimeAsync(3_000)
    await takenA
    expect(attemptsA).toBe(2)
    clientA.stop()

    // Case 2: failed hello parked before helloTaken() -> later helloTaken() releases suspend-only wait and honors Retry-After.
    let attemptsB = 0
    const clientB = startStubPollClient('u_r4_b', async (path, _body, schema) =>
      path === CONNECTOR_PATHS.hello
        ? ++attemptsB === 1
          ? failed503(5_000)
          : { ok: true, value: schema.parse(okHello(attemptsB)) }
        : new Promise(() => {})
    )
    await vi.advanceTimersByTimeAsync(100)
    expect(attemptsB).toBe(1)
    const takenB = clientB.helloTaken()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(attemptsB).toBe(1)
    await vi.advanceTimersByTimeAsync(1_200)
    await takenB
    expect(attemptsB).toBe(2)
    clientB.stop()

    // Case 3: audience-v2 400 event-batch refusal parked while suspended -> helloTaken() releases eventRequests pause.
    publishSystemResume()
    let attemptsC = 0
    let eventsCalls = 0
    const pollHold = Promise.withResolvers<{
      ok: false
      status: number
      error: string
      reason: string
      retryAfterMs: null
    }>()
    const clientC = startStubPollClient('u_r4_c', async (path, _body, schema) => {
      if (path === CONNECTOR_PATHS.hello) {
        return {
          ok: true,
          value: schema.parse(okHello(++attemptsC, [CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE]))
        }
      }
      if (path === CONNECTOR_PATHS.events) {
        if (++eventsCalls === 1) {
          publishSystemSuspend()
          return {
            ok: false,
            status: 400,
            error: 'bad_request',
            reason: 'invalid_audience',
            retryAfterMs: null
          }
        }
        return { ok: true, value: schema.parse(undefined) }
      }
      return attemptsC === 1 ? pollHold.promise : new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(20)
    expect(attemptsC).toBe(1)
    expect(eventsCalls).toBe(1)
    pollHold.resolve({
      ok: false,
      status: 409,
      error: 'hello_required',
      reason: 'hello_required',
      retryAfterMs: null
    })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(attemptsC).toBe(1)
    const takenC = clientC.helloTaken()
    await vi.advanceTimersByTimeAsync(500)
    await takenC
    expect(attemptsC).toBe(2)
    clientC.stop()
  })

  // Round 4 Fix (b): connector-poll-client.ts:278
  it('keeps unattended rehello after a 409 poll refusal gated while suspended until resume', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    let helloAttempts = 0
    const pollHold = Promise.withResolvers<{
      ok: false
      status: number
      error: string
      reason: string
      retryAfterMs: null
    }>()
    startStubPollClient('u_r4_409', async (path, _body, schema) => {
      if (path === CONNECTOR_PATHS.hello) {
        return {
          ok: true,
          value: schema.parse({ v: 1, helloRev: ++helloAttempts, features: ['answer'] })
        }
      }
      if (path === CONNECTOR_PATHS.events) {
        return { ok: true, value: schema.parse(undefined) }
      }
      return helloAttempts === 1 ? pollHold.promise : new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(20)
    expect(helloAttempts).toBe(1)

    publishSystemSuspend()
    pollHold.resolve({
      ok: false,
      status: 409,
      error: 'hello_required',
      reason: 'hello_required',
      retryAfterMs: null
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(helloAttempts).toBe(1)

    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50)
    expect(helloAttempts).toBe(2)
  })

  // Round 4 Fix (c): relay-renewal-origin.ts:104
  it('preserves server Retry-After from a wrapped 503 RelayTokenUnansweredError across suspend and resume', async () => {
    await verifyBrokerRetryAfterAcrossSuspend(503)
  })
})
