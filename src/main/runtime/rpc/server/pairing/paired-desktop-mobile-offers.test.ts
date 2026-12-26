// Security boundary: only a top-level runtime pairing (a desktop, or a browser paired with its own
// link) may mint mobile pairing offers or list/revoke phones it added; phones, relayed phones,
// session-only and relayed browsers and teammates are refused.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '../../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import {
  PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
  PAIRED_DESKTOP_LIST_MOBILE_METHOD,
  PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY,
  PAIRED_DESKTOP_REVOKE_MOBILE_METHOD
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import {
  decodePairingOffer,
  parsePairingCode
} from '../../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcRequest } from '../../core'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'
import { WebSocketListener } from '../websocket-listener'
import type { DeviceEntry } from './device-entry'

class TestRpcServer extends OrcaRuntimeRpcServer {
  inspectPairedDesktopGate(device: DeviceEntry) {
    return this.parts.pairedDeviceContexts.contextFor(device, undefined, undefined)
      .pairedDesktopMobileOffers
  }

  dispatchWithScope(request: RpcRequest, options: RpcDispatchStreamingOptions) {
    return this.parts.dispatcher.dispatch(request, options)
  }
}

const RELAY_HOST_ID = 'relayHostId00001'
const NOW = 1_800_000_000_000
const INVITE_EXPIRES_AT = NOW + 60_000

function mockRelayProvider(mode: 'ok' | 'signed-out') {
  return {
    createPairingRelay: async (relayDeviceId: string) => {
      if (mode === 'signed-out') {
        throw Object.assign(new Error('Sign in to Orca to use Relay.'), {
          code: 'relay_signed_out'
        })
      }
      return {
        relay: {
          v: 1 as const,
          directorUrl: 'https://director.example.com',
          cellUrl: 'https://cell.example.com',
          assignmentEpoch: 1,
          relayHostId: RELAY_HOST_ID,
          inviteToken: 'A'.repeat(43),
          e2eeFraming: 2 as const,
          inviteExpiresAt: INVITE_EXPIRES_AT
        },
        binding: {
          relayHostId: RELAY_HOST_ID,
          relayDeviceId,
          ownerIdentityKey: 'owner',
          inviteExpiresAt: INVITE_EXPIRES_AT
        }
      }
    },
    onDeviceRevokeQueued: () => {},
    getEndpoints: async () => {
      throw new Error('unused')
    },
    provisionRelay: async () => {
      throw new Error('unused')
    }
  }
}

describe('paired desktop mobile offers security boundary', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  async function startPairedDesktop(pairingAddress: string) {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-mobile-address-'))
    const server = new TestRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      serveNetworkSources: { allowPublic: false, refusePublic: true, pairingAddress }
    })
    onTestFinished(async () => {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    })
    await server.start()
    const desktop = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime' })
    if (!desktop.available) {
      throw new Error('Expected desktop pairing offer')
    }
    const registry = server.getDeviceRegistry()!
    registry.updateLastSeen(desktop.deviceId)
    const offers = server.inspectPairedDesktopGate(registry.getDevice(desktop.deviceId)!)!
    return { server, offers }
  }

  // Model a container listener without opening a network port on the test machine.
  function mockNetworkListener() {
    return vi.spyOn(WebSocketListener.prototype, 'bound', 'get').mockReturnValue('172.18.0.2')
  }

  it('uses the serve pairing address in a desktop-issued phone QR only for a network listener', async () => {
    const { offers } = await startPairedDesktop('https://orca.example.com:8443/runtime')
    const create = () => offers.create({ connectionMode: 'local-only' })
    expect(await create()).toMatchObject({ available: false, reason: 'no_route' })

    using _bound = mockNetworkListener()
    const phone = await create()
    if (!phone.available) {
      throw new Error(phone.reason)
    }
    expect(decodePairingOffer(phone.pairingUrl).endpoint).toBe(
      'wss://orca.example.com:8443/runtime'
    )
  })

  it('falls back to the bound address when the serve pairing address is blank', async () => {
    const { offers } = await startPairedDesktop('   ')
    using _bound = mockNetworkListener()
    const phone = await offers.create({ connectionMode: 'local-only' })
    if (!phone.available) {
      throw new Error(phone.reason)
    }
    expect(new URL(decodePairingOffer(phone.pairingUrl).endpoint).hostname).toBe('172.18.0.2')
  })

  it('keeps the pending Relay invite when the replacement address is invalid', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const { server, offers } = await startPairedDesktop('0.0.0.0')
    server.setMobileRelayPairingProvider(mockRelayProvider('ok'))
    const relay = await offers.create({ connectionMode: 'automatic' })
    if (!relay.available) {
      throw new Error(relay.reason)
    }
    expect(decodePairingOffer(relay.pairingUrl).relay?.relayHostId).toBe(RELAY_HOST_ID)

    using _bound = mockNetworkListener()
    expect(await offers.create({ connectionMode: 'local-only' })).toMatchObject({
      available: false,
      reason: 'invalid_advertised_endpoint'
    })
    expect(server.getRelayRevokeOutbox().pendingFor('owner', RELAY_HOST_ID)).toEqual([])
    expect(server.getDeviceRegistry()!.getDevice(relay.deviceId)).toMatchObject({
      lastSeenAt: 0,
      relayBinding: { relayHostId: RELAY_HOST_ID }
    })
  })

  it('allows only top-level runtime pairings and isolates own-added mobile devices', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-paired-desktop-mobile-offer-'))
    const server = new TestRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    server.setMobileRelayPairingProvider(mockRelayProvider('ok'))

    const connections: RemoteRuntimeSharedControlConnection[] = []
    const connect = (offerUrl: string) => {
      const parsed = parsePairingCode(offerUrl)!
      const conn = new RemoteRuntimeSharedControlConnection(
        pairedRuntimeConnectionFromOffer(parsed)
      )
      connections.push(conn)
      return conn
    }

    try {
      const registry = server.getDeviceRegistry()!
      const desktopAOffer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Desktop A'
      })
      if (!desktopAOffer.available) {
        throw new Error('Expected Desktop A pairing offer')
      }
      registry.updateLastSeen(desktopAOffer.deviceId)
      const desktopBOffer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Desktop B'
      })
      const phoneOffer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'mobile',
        name: 'Direct Phone'
      })
      if (!desktopBOffer.available || !phoneOffer.available) {
        throw new Error('Expected test pairing offers')
      }

      const desktopAConn = connect(desktopAOffer.pairingUrl)
      const desktopBConn = connect(desktopBOffer.pairingUrl)
      const phoneConn = connect(phoneOffer.pairingUrl)

      const status = await desktopAConn.request<{ capabilities?: string[] }>(
        'status.get',
        undefined,
        5000
      )
      expect(status).toMatchObject({ ok: true })
      if (status.ok) {
        expect(status.result.capabilities).toContain(PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY)
      }

      // Loopback host: local-only refused without widening; automatic succeeds via Relay (direct: false).
      const localOnly = await desktopAConn.request(
        PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
        { connectionMode: 'local-only' },
        5000
      )
      expect(localOnly).toMatchObject({
        ok: true,
        result: { available: false, reason: 'no_route' }
      })
      expect(new URL(server.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')

      const autoOffer = await desktopAConn.request<{
        available: true
        pairingUrl: string
        deviceId: string
      }>(PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD, { connectionMode: 'automatic' }, 5000)
      expect(autoOffer).toMatchObject({
        ok: true,
        result: {
          available: true,
          connectionMode: 'automatic',
          direct: false,
          offerExpiresAt: NOW + 10 * 60 * 1000
        }
      })
      expect(new URL(server.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')

      const offerResult = autoOffer.ok ? autoOffer.result : null
      const decoded = decodePairingOffer(offerResult!.pairingUrl)
      expect(decoded?.scope).toBe('mobile')
      expect(decoded?.relay?.relayHostId).toBe(RELAY_HOST_ID)

      // Mark the phone paired and fork a device-key row (modern phone flow) to verify list/revoke.
      registry.updateLastSeen(offerResult!.deviceId)
      const forked = registry.forkDeviceKey(offerResult!.deviceId, 'B'.repeat(43), 'iPhone 16')
      // Also create a phone owned by Desktop B.
      const otherOffer = await desktopBConn.request<{ available: true; deviceId: string }>(
        PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
        { connectionMode: 'automatic' },
        5000
      )
      expect(otherOffer).toMatchObject({ ok: true, result: { available: true } })
      const otherDeviceId = otherOffer.ok ? otherOffer.result.deviceId : ''
      registry.updateLastSeen(otherDeviceId)

      const listA = await desktopAConn.request(PAIRED_DESKTOP_LIST_MOBILE_METHOD, null, 5000)
      expect(listA).toMatchObject({
        ok: true,
        result: { devices: [{ deviceId: forked.deviceId, name: 'iPhone 16' }] }
      })

      // Desktop A cannot revoke Desktop B's phone or Desktop B itself.
      expect(
        await desktopAConn.request(
          PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
          { deviceId: otherDeviceId },
          5000
        )
      ).toMatchObject({ ok: true, result: { status: 'not_found' } })
      expect(
        await desktopAConn.request(
          PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
          { deviceId: desktopBOffer.deviceId },
          5000
        )
      ).toMatchObject({ ok: true, result: { status: 'not_found' } })

      // Desktop A can revoke its own forked phone, cleaning up the superseded anchor too.
      expect(
        await desktopAConn.request(
          PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
          { deviceId: forked.deviceId },
          5000
        )
      ).toMatchObject({ ok: true, result: { status: 'revoked' } })
      expect(registry.getDevice(forked.deviceId)).toBeNull()
      expect(registry.getDevice(offerResult!.deviceId)).toBeNull()

      // Signed-out Relay returns relay_signed_out (never silently falls back).
      server.setMobileRelayPairingProvider(mockRelayProvider('signed-out'))
      const signedOut = await desktopAConn.request(
        PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
        { connectionMode: 'automatic', rotate: true },
        5000
      )
      expect(signedOut).toMatchObject({
        ok: true,
        result: {
          available: false,
          reason: 'relay_mint_failed',
          relayFailure: { code: 'relay_signed_out' }
        }
      })

      // Phone caller is refused on all three methods.
      for (const [method, params] of [
        [PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD, { connectionMode: 'automatic' }],
        [PAIRED_DESKTOP_LIST_MOBILE_METHOD, null],
        [PAIRED_DESKTOP_REVOKE_MOBILE_METHOD, { deviceId: otherDeviceId }]
      ] as const) {
        expect(await phoneConn.request(method, params, 5000)).toMatchObject({
          ok: false,
          error: { code: 'forbidden' }
        })
      }

      // Delegated phone, browser child, ephemeral browser, and bot-share teammate are refused.
      const desktopAEntry = registry.getDevice(desktopAOffer.deviceId)!
      const [delegatedPhone, browserChild] = registry.upsertDelegatedMobileDevices(desktopAEntry, [
        { phoneKey: 'p1', name: 'Relayed Phone' },
        { phoneKey: 'b1', name: 'Browser Child', scope: 'runtime', browser: true }
      ])
      const ephemeralFork = registry.forkDeviceKey(
        desktopAOffer.deviceId,
        'C'.repeat(43),
        'Browser Tab',
        { ephemeral: true }
      )
      expect(server.inspectPairedDesktopGate(delegatedPhone!)).toBeUndefined()
      expect(server.inspectPairedDesktopGate(browserChild!)).toBeUndefined()
      expect(server.inspectPairedDesktopGate(ephemeralFork)).toBeUndefined()

      // Teammate (bot-share) is refused in both chats-only and workspace tiers.
      for (const workspaceTier of [undefined, true as const]) {
        const res = await server.dispatchWithScope(
          {
            id: 'teammate-req',
            authToken: '',
            method: PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
            params: { connectionMode: 'automatic' }
          },
          {
            callerScope: {
              kind: 'bot-share',
              botId: 'bot-1',
              accountId: 'acct-1',
              ...(workspaceTier ? { workspaceTier } : {})
            }
          }
        )
        expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      }

      // Revoking Desktop B cascades to the phone Desktop B created.
      expect(server.revokeRuntimeAccess(desktopBOffer.deviceId)).toBe(true)
      expect(registry.getDevice(otherDeviceId)).toBeNull()
    } finally {
      for (const conn of connections) {
        conn.close()
      }
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
