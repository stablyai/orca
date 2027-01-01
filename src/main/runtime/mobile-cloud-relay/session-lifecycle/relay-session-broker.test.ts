import { EventEmitter } from 'node:events'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { RelayAuthCoordinator } from '../authentication/relay-auth-coordinator'
import { DesktopRelayService } from '../desktop-relay-service'
import { deriveRelayHostId } from '../director/relay-http-client'
import { sealRelayHostChallenge } from '../testing/relay-host-challenge.test-fixture'
import { RelaySessionBroker } from './relay-session-broker'
import type { RelaySessionBrokerOptions } from './relay-session-broker-contract'

const MINUTE = 60_000
const AUTH = 'https://auth.example.test'
const CELL = 'https://cell.example.test'
const SECRET = 'S'.repeat(43)
const AUTH_CONFIG = {
  apiBaseUrl: AUTH,
  authorizeEndpoint: `${AUTH}/authorize`,
  sessionEndpoint: `${AUTH}/session`,
  refreshEndpoint: `${AUTH}/refresh`,
  capabilitiesEndpoint: `${AUTH}/capabilities`,
  profileEndpoint: `${AUTH}/profile`,
  orgEndpoint: `${AUTH}/org`,
  logoutEndpoint: `${AUTH}/logout`,
  relayTokenEndpoint: `${AUTH}/relay-token`,
  connectorTokenEndpoint: `${AUTH}/connector-token`,
  relayDirectorUrl: 'https://director.example.test',
  clientId: 'client',
  scope: 'openid'
}

class RelaySocket extends EventEmitter {
  readyState = 1
  readonly OPEN = 1
  constructor(private readonly receive: (socket: RelaySocket, frame: string) => void) {
    super()
    queueMicrotask(() => this.emit('open'))
  }
  deliver(message: object): void {
    this.emit('message', Buffer.from(JSON.stringify(message)), false)
  }
  send(frame: string): void {
    this.receive(this, frame)
  }
  ping(): void {
    this.emit('pong')
  }
  close(code = 1000): void {
    if (this.readyState === 1) {
      this.readyState = 3
      this.emit('close', code)
    }
  }
  terminate(): void {
    this.close(1006)
  }
}

/** The auth server, director and cell, all on the true time; the desktop runs `skewMs` off it. */
class SkewedRelay {
  skewMs = 0
  tokenTtlMs = 5 * MINUTE
  leaseMs = 10 * MINUTE
  failNextExchange = false
  exchanges = 0
  lateExchanges = 0
  closesExpired = false
  /** The team the servers have for this account. */
  team = 'org-1'
  expiredCloses = 0
  readonly sockets: RelaySocket[] = []
  private readonly keys = nacl.box.keyPair()
  private readonly relayHostId = deriveRelayHostId(this.keys.publicKey)
  private tokenExpiresAt = Infinity
  private broker: RelaySessionBroker | null = null

  constructor(skewMs: number) {
    this.jumpDesktopClock(skewMs)
  }

  jumpDesktopClock(byMs: number): void {
    vi.setSystemTime(Date.now() + byMs)
    this.skewMs += byMs
  }

  private now(): number {
    return Date.now() - this.skewMs
  }

  async connect(options: Partial<RelaySessionBrokerOptions> = {}): Promise<RelaySessionBroker> {
    this.broker = await RelaySessionBroker.connect({
      authConfig: AUTH_CONFIG,
      accessToken: 'access',
      identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
      keypair: {
        ...this.keys,
        publicKeyB64: Buffer.from(this.keys.publicKey).toString('base64')
      },
      appVersion: '1.0.0',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no phone connects here, so only attachTransport is called.
      mobileSocketWiring: { attachTransport: () => () => {} } as unknown as MobileSocketWiring,
      isCurrent: () => true,
      refreshAccessToken: async () => ({ accessToken: 'access' }),
      onStatus: () => {},
      fetch: async (input) => this.answer(String(input)),
      createControlSocket: () => this.accept(),
      random: () => 0.5,
      ...options
    })
    return this.broker
  }

  desktopService(): DesktopRelayService {
    return new DesktopRelayService({
      authConfig: AUTH_CONFIG,
      userDataPath: '/unused',
      appVersion: '1.0.0',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the service reads while minting an invite.
      runtimeRpc: {
        getE2EEKeypair: () => ({ ...this.keys, publicKeyB64: '' }),
        getMobileSocketWiring: () => ({}),
        getRelayRevokeOutbox: () => ({ pendingFor: () => [], dropLeftovers: () => {} }),
        getDeviceRegistry: () => ({ listDevices: () => [] }),
        getBotShareDevices: () => null
      } as unknown as OrcaRuntimeRpcServer,
      onStatus: () => {}
    })
  }

  close(): void {
    this.broker?.closeNow()
  }

  pairingUrl(minted: Awaited<ReturnType<RelaySessionBroker['createPairingRelay']>>): string {
    return encodePairingOffer(
      {
        v: 2,
        endpoint: 'ws://192.0.2.1:6768',
        deviceToken: 'device-token',
        publicKeyB64: Buffer.from(this.keys.publicKey).toString('base64'),
        scope: 'mobile',
        relay: minted.relay
      },
      minted.now
    )
  }

  private answer(url: string): Response {
    const headers = { date: new Date(this.now()).toUTCString() }
    if (url.endsWith('/v1/assign')) {
      return Response.json({ v: 1, cellUrl: CELL, assignmentEpoch: 1, lease: 'l' }, { headers })
    }
    this.exchanges++
    if (this.failNextExchange) {
      this.failNextExchange = false
      return new Response(null, { status: 503 })
    }
    this.lateExchanges += this.now() > this.tokenExpiresAt ? 1 : 0
    this.tokenExpiresAt = this.now() + this.tokenTtlMs
    return Response.json({ relayToken: 'jwt', expiresAt: this.tokenExpiresAt }, { headers })
  }

  private accept(): WebSocket {
    const socket = new RelaySocket((from, frame) => this.receive(from, JSON.parse(frame)))
    this.sockets.push(socket)
    const pings = setInterval(() => {
      if (this.closesExpired && this.now() > this.tokenExpiresAt + MINUTE) {
        this.expiredCloses++
        socket.close(4401)
        return
      }
      socket.deliver({ type: 'ping', t: this.now() })
    }, 5_000)
    socket.once('close', () => clearInterval(pings))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelaySocket implements the members the control uses.
    return socket as unknown as WebSocket
  }

  private receive(socket: RelaySocket, frame: Record<string, unknown>): void {
    if (frame.type === 'host-hello') {
      const issuedAt = this.now()
      socket.deliver({
        type: 'host-challenge',
        ...sealRelayHostChallenge({
          origin: CELL,
          challengeId: 'challenge-1',
          issuedAt,
          expiresAt: issuedAt + 10_000,
          relayHostId: this.relayHostId,
          hostKey: this.keys.publicKey,
          organizationId: this.team,
          assignmentEpoch: 1,
          ...(typeof frame.previousGeneration === 'number'
            ? { previousGeneration: frame.previousGeneration, resumeRequested: true }
            : {})
        })
      })
    } else if (frame.type === 'host-challenge-ack') {
      socket.deliver({
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: SECRET,
        leaseExpiresAt: this.now() + this.leaseMs,
        activeConnIds: [],
        pendingConns: []
      })
    } else if (frame.type === 'invite-create') {
      socket.deliver({
        type: 'invite-created',
        reqId: frame.reqId,
        inviteToken: SECRET,
        expiresAt: this.now() + 9.5 * MINUTE,
        maxAttempts: 5
      })
    }
  }
}

// A wrong local clock kept the whole relay down (#31799), and timers left on it turned one desktop
// into hundreds of token exchanges a minute.
describe('RelaySessionBroker on a wrong local clock', () => {
  let relay: SkewedRelay

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    relay.close()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each([20 * MINUTE, -20 * MINUTE])(
    'connects, pairs, and renews and rotates on time with a clock %i ms off',
    async (skewMs) => {
      relay = new SkewedRelay(skewMs)
      const broker = await relay.connect()
      expect(relay.pairingUrl(await broker.createPairingRelay('phone'))).toMatch(/^orca:/)

      relay.failNextExchange = true
      await vi.advanceTimersByTimeAsync(10 * MINUTE)

      expect(broker.isLive()).toBe(true)
      // At 0, then 191 s apart, plus one 10 s retry after the refused exchange.
      expect(relay.exchanges).toBe(5)
      // The 10 min control lease is rotated once.
      expect(relay.sockets).toHaveLength(2)
    }
  )

  // Judged expired at once, a fresh invite no longer keeps the relay up for the phone scanning it.
  it.each([20 * MINUTE, -20 * MINUTE])(
    'keeps relay demand for the whole invite with a clock %i ms off',
    async (skewMs) => {
      relay = new SkewedRelay(skewMs)
      const broker = await relay.connect()
      vi.spyOn(RelayAuthCoordinator.prototype, 'reconcile').mockImplementation(() => {})
      vi.spyOn(RelayAuthCoordinator.prototype, 'waitForReadiness').mockResolvedValue({
        ready: true,
        broker
      })
      const service = relay.desktopService()
      const { binding } = await service.createPairingRelay('phone')
      service.stop()
      expect(binding.inviteExpiresAt).toBe(Date.now() + 9.5 * MINUTE)
    }
  )

  it('recovers a control dropped by a clock jump using the assign answer', async () => {
    relay = new SkewedRelay(0)
    const broker = await relay.connect()
    relay.jumpDesktopClock(20 * MINUTE)
    relay.sockets[0].terminate()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(relay.exchanges).toBe(1)
    expect(broker.isLive()).toBe(true)
  })

  it('names the clock when it jumps while connected, and does not flood token exchanges', async () => {
    relay = new SkewedRelay(0)
    const broker = await relay.connect()
    await vi.advanceTimersByTimeAsync(1_000)
    relay.jumpDesktopClock(20 * MINUTE)

    await expect(broker.createPairingRelay('phone')).rejects.toMatchObject({
      code: 'relay_clock_skew',
      clockOffsetMs: 20 * MINUTE
    })
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(relay.exchanges).toBeLessThan(25)
    expect(broker.isLive()).toBe(true)
    expect(relay.pairingUrl(await broker.createPairingRelay('phone'))).toMatch(/^orca:/)
  })

  it('loses the control once, not every token lifetime, when the clock jumps back', async () => {
    relay = new SkewedRelay(0)
    relay.closesExpired = true
    // As in production: no early rotation finds the wrong clock before the token expires.
    relay.leaseMs = 360 * MINUTE
    await relay.connect()
    await vi.advanceTimersByTimeAsync(1_000)
    relay.jumpDesktopClock(-20 * MINUTE)
    await vi.advanceTimersByTimeAsync(20 * MINUTE)
    expect(relay.expiredCloses).toBe(1)
  })

  it('still renews tokens far shorter than the renewal margin before they expire', async () => {
    relay = new SkewedRelay(0)
    relay.tokenTtlMs = 20_000
    const broker = await relay.connect()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(relay.exchanges).toBeGreaterThan(10)
    expect(relay.lateExchanges).toBe(0)
    expect(broker.isLive()).toBe(true)
  })
})

// Somebody taken out of their team kept trying with it, and lost the relay for up to an hour.
describe('Relay after the account’s team changed elsewhere', () => {
  let relay: SkewedRelay
  let coordinator: RelayAuthCoordinator
  /** What this computer last read of the account; only a refused token makes it ask again. */
  let known: { team: string; token: string }
  let asked: number
  let signInFails: boolean

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    relay = new SkewedRelay(0)
    known = { team: 'org-1', token: 'token-1' }
    asked = 0
    signInFails = false
    coordinator = new RelayAuthCoordinator({
      readContext: async (rejected) => {
        if (rejected === known.token) {
          asked++
          if (signInFails) {
            throw new Error('unavailable')
          }
          known = { team: relay.team, token: `token-${asked + 1}` }
        }
        return {
          identity: { userId: 'user-1', profileId: 'profile-1', organizationId: known.team },
          accessToken: known.token,
          relayEntitled: true
        }
      },
      openBroker: ({ context, isCurrent, refreshAccessToken }) =>
        relay.connect({
          identity: context.identity,
          accessToken: context.accessToken,
          isCurrent,
          refreshAccessToken,
          onSelfClose: () => coordinator.ensureLive()
        }),
      onStatus: () => {},
      random: () => 0.5
    })
  })
  afterEach(() => {
    coordinator.stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const start = async (): Promise<void> => {
    coordinator.reconcile()
    await vi.advanceTimersByTimeAsync(20_000)
  }

  it('asks for the account once when Relay names another team, and connects', async () => {
    relay.team = ''
    await start()
    expect(coordinator.getLiveBroker()).not.toBeNull()
    expect(asked).toBe(1)
  })

  it('does so too when an open connection drops', async () => {
    await start()
    expect(asked).toBe(0)
    relay.team = ''
    relay.sockets[0].close(4401)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(coordinator.getLiveBroker()).not.toBeNull()
    expect(asked).toBe(1)
  })

  // Everybody in a changed team asks at once: a failing sign-in service must not get it repeated.
  it('asks once in five minutes while the sign-in service fails, then connects', async () => {
    relay.team = ''
    signInFails = true
    await start()
    await vi.advanceTimersByTimeAsync(4.5 * MINUTE)
    expect(asked).toBe(1)
    signInFails = false
    await vi.advanceTimersByTimeAsync(6 * MINUTE)
    expect(asked).toBe(2)
    expect(coordinator.getLiveBroker()).not.toBeNull()
  })

  it('connects at once when a renewal finds the team changed, and never after a fence', async () => {
    await start()
    relay.team = 'org-2'
    known = { team: 'org-2', token: 'token-2' }
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    expect(relay.sockets).toHaveLength(2)
    expect(coordinator.getLiveBroker()).not.toBeNull()
    coordinator.fenceAndCloseNow()
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    expect(relay.sockets).toHaveLength(2)
  })
})
