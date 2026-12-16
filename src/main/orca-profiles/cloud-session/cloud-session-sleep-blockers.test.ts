import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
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
import { signInCloudSession } from './profile-cloud-session-owner'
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
})
