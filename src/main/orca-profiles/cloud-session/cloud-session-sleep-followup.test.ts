import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import {
  CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE,
  CONNECTOR_PATHS
} from '../../../shared/connectors/connector-cloud-contract'
import { ConnectorPollClient } from '../../connector-cloud/connector-poll-client'
import { ConnectorTurnEvents } from '../../connector-cloud/connector-turn-events'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { publishSystemResume, publishSystemSuspend } from '../../power/system-power-lifecycle'
import { renewRelayAuthorization } from '../../runtime/mobile-cloud-relay/session-lifecycle/relay-renewal-origin'
import { RelaySessionBroker } from '../../runtime/mobile-cloud-relay/session-lifecycle/relay-session-broker'
import type { MobileSocketWiring } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { OrcaCloudRequestError, refreshOrcaCloudSession } from '../cloud-auth/profile-cloud-client'
import {
  getOrcaCloudAuthConfig,
  type OrcaCloudAuthConfig
} from '../cloud-auth/profile-cloud-auth-config'

function testAuthConfig(apiUrl: string): OrcaCloudAuthConfig {
  const resolved = getOrcaCloudAuthConfig(
    { ORCA_CLOUD_API_URL: apiUrl, ORCA_CLOUD_CLIENT_ID: 'orca-desktop', ORCA_RELAY_URL: apiUrl },
    false,
    false
  )
  if (!resolved.configured) {
    throw new Error('expected configured test auth config')
  }
  return resolved.config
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

describe('sleep-gate follow-up regression proofs', () => {
  let userDataPath: string
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-sleep-followup-'))
    publishSystemResume()
  })

  afterEach(async () => {
    publishSystemResume()
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
    rmSync(userDataPath, { recursive: true, force: true })
    vi.useRealTimers()
  })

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

  // Follow-up 1 (connector-poll-client.ts:127)
  it('carries sayChanged() foreground intent across a 409 rehello spread during suspension while keeping subsequent unattended 409 recovery gated', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    let helloAttempts = 0
    const pollHold1 = Promise.withResolvers<{
      ok: false
      status: number
      error: string
      reason: string
      retryAfterMs: null
    }>()
    const pollHold2 = Promise.withResolvers<{
      ok: false
      status: number
      error: string
      reason: string
      retryAfterMs: null
    }>()
    const client = startStubPollClient('u_fu_1', async (path, _body, schema) => {
      if (path === CONNECTOR_PATHS.hello) {
        return {
          ok: true,
          value: schema.parse({ v: 1, helloRev: ++helloAttempts, features: ['answer'] })
        }
      }
      if (path === CONNECTOR_PATHS.events) {
        return { ok: true, value: schema.parse(undefined) }
      }
      if (helloAttempts === 1) {
        return pollHold1.promise
      }
      if (helloAttempts === 2) {
        return pollHold2.promise
      }
      return new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(20)
    expect(helloAttempts).toBe(1)

    // Enter 409 rehello spread (6s for random=0.1) while suspended; no suspension wait exists yet.
    publishSystemSuspend()
    pollHold1.resolve({
      ok: false,
      status: 409,
      error: 'hello_required',
      reason: 'hello_required',
      retryAfterMs: null
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(helloAttempts).toBe(1)

    // sayChanged() during the 409 spread must carry foreground intent into the next cycle and send hello #2.
    client.sayChanged()
    await vi.advanceTimersByTimeAsync(50)
    expect(helloAttempts).toBe(2)

    // Resume briefly so poll #2 goes out, then suspend again and refuse poll #2 with 409 (unattended).
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(20)
    publishSystemSuspend()
    pollHold2.resolve({
      ok: false,
      status: 409,
      error: 'hello_required',
      reason: 'hello_required',
      retryAfterMs: null
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(helloAttempts).toBe(2)

    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50)
    expect(helloAttempts).toBe(3)
  })

  // Follow-up 2 (connector-poll-control.ts:147)
  it('keeps an active event-rejection Retry-After floor when an already-issued poll succeeds before helloTaken()', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    let helloAttempts = 0
    let eventsCalls = 0
    let pollCalls = 0
    const eventsHold = Promise.withResolvers<{
      ok: false
      status: number
      error: string
      reason: string
      retryAfterMs: number
    }>()
    const pollHold = Promise.withResolvers<{ ok: true; value: unknown }>()
    const client = startStubPollClient('u_fu_2', async (path, _body, schema) => {
      if (path === CONNECTOR_PATHS.hello) {
        return {
          ok: true,
          value: schema.parse({
            v: 1,
            helloRev: ++helloAttempts,
            features: [CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE]
          })
        }
      }
      if (path === CONNECTOR_PATHS.events) {
        if (++eventsCalls === 1) {
          return eventsHold.promise
        }
        return { ok: true, value: schema.parse(undefined) }
      }
      if (++pollCalls === 1) {
        const res = await pollHold.promise
        return { ok: true, value: schema.parse(res.value) }
      }
      return new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(20)
    expect(helloAttempts).toBe(1)
    expect(eventsCalls).toBe(1)
    expect(pollCalls).toBe(1)

    // Suspend and fail the audience-v2 events batch with 400 Retry-After: 60 while poll #1 is in flight.
    publishSystemSuspend()
    eventsHold.resolve({
      ok: false,
      status: 400,
      error: 'bad_request',
      reason: 'invalid_audience',
      retryAfterMs: 60_000
    })
    await vi.advanceTimersByTimeAsync(20)

    // Already-issued poll succeeds and calls pollBackoff.reset(); must NOT wipe the 60s event-rejection floor.
    pollHold.resolve({
      ok: true,
      value: { v: 1, serverNow: Date.now(), holdMs: 0, deliveries: [] }
    })
    await vi.advanceTimersByTimeAsync(20)

    // Foreground helloTaken() releases suspension wait, but must still honor the 60s Retry-After floor.
    void client.helloTaken()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(helloAttempts).toBe(1)

    await vi.advanceTimersByTimeAsync(11_000)
    expect(helloAttempts).toBe(2)
  })

  // Follow-up 3 (relay-renewal-origin.ts:60)
  it('defers relay-token exchange when suspension starts while refreshAccessToken() is in flight', async () => {
    const kp = nacl.box.keyPair()
    let fetchCalls = 0
    const result = await renewRelayAuthorization(
      {
        authConfig: testAuthConfig('https://cloud.example.test'),
        keypair: { publicKey: kp.publicKey, secretKey: kp.secretKey, publicKeyB64: '' },
        isCurrent: () => true,
        refreshAccessToken: async () => {
          publishSystemSuspend()
          return { accessToken: 'at_refreshed_during_suspend' }
        },
        fetch: async () => {
          fetchCalls++
          return new Response(
            JSON.stringify({ relayToken: 'relay_should_not_send', expiresAt: Date.now() + 60_000 }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
      },
      undefined
    )
    expect(result).toEqual({ kind: 'deferred' })
    expect(fetchCalls).toBe(0)
  })

  // Follow-up 4 (relay-renewal-origin.ts:105 + profile-cloud-client.ts)
  it('propagates Retry-After on OrcaCloudRequestError and honors it across suspend and resume on RelaySessionBroker renewal', async () => {
    // Part A: real HTTP 429 with Retry-After: 60 through refreshOrcaCloudSession -> OrcaCloudRequestError.retryAfterMs.
    const srv: Server = createServer((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' })
      res.end(JSON.stringify({ error: 'rate_limited' }))
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('expected TCP address')
    }
    const authConfig = testAuthConfig(`http://127.0.0.1:${addr.port}`)
    let caughtError: unknown = null
    try {
      await refreshOrcaCloudSession(authConfig, {
        accessToken: 'at_fu4',
        refreshToken: 'rt_fu4',
        expiresAt: 1_000,
        identity: { userId: 'u_fu4', cloudProfileId: 'cp_fu4' },
        organizations: [],
        capabilities: { flags: {}, receivedAt: 1_000, refreshedAt: 1_000 }
      })
    } catch (error) {
      caughtError = error
    }
    expect(caughtError).toBeInstanceOf(OrcaCloudRequestError)
    if (!(caughtError instanceof OrcaCloudRequestError)) {
      throw new Error('expected OrcaCloudRequestError')
    }
    expect(caughtError.statusCode).toBe(429)
    expect(caughtError.retryAfterMs).toBe(60_000)

    // Part B: live RelaySessionBroker preserves that OrcaCloudRequestError Retry-After floor across suspend/resume.
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const kp = nacl.box.keyPair()
    let refreshCalls = 0
    let relayTokenCalls = 0
    const fakeFetch: typeof globalThis.fetch = async (input) => {
      if (String(input).endsWith('/v1/desktop/auth/relay-token')) {
        relayTokenCalls++
        return new Response(
          JSON.stringify({
            relayToken: `relay_jwt_fu4_${relayTokenCalls}`,
            expiresAt: Date.now() + (relayTokenCalls === 1 ? 90_500 : 300_000)
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({
          v: 1,
          cellUrl: `http://127.0.0.1:${addr.port}`,
          assignmentEpoch: 1,
          lease: 'lease_fu4'
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }

    const broker = await RelaySessionBroker.connect({
      authConfig,
      accessToken: 'at_fu4_initial',
      identity: { userId: 'u_fu4', profileId: 'p_fu4', organizationId: 'o_fu4' },
      keypair: { publicKey: kp.publicKey, secretKey: kp.secretKey, publicKeyB64: '' },
      appVersion: '1.0.0',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake only invokes attachTransport/prepareEarlyRelayE2EE.
      mobileSocketWiring: {
        attachTransport: () => () => {},
        prepareEarlyRelayE2EE: () => {}
      } as unknown as MobileSocketWiring,
      isCurrent: () => true,
      refreshAccessToken: async () => {
        refreshCalls++
        if (refreshCalls === 1) {
          publishSystemSuspend()
          throw caughtError
        }
        return { accessToken: 'at_fu4_recovered' }
      },
      onStatus: () => {},
      fetch: fakeFetch,
      now: () => Date.now(),
      random: () => 0.5,
      createControlSocket: createFakeBrokerControlSocket
    })
    cleanups.push(() => broker.closeNow())
    expect(relayTokenCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(refreshCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(200)
    publishSystemResume()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(refreshCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(refreshCalls).toBe(2)
    expect(relayTokenCalls).toBe(2)
    expect(broker.isLive()).toBe(true)
  })
})
