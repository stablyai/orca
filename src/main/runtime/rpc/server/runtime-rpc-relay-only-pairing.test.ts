import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { OrcaRuntimeService } from '../../orca-runtime'
import { STATUS_METHODS } from '../methods/host-management/status'
import { requestMobilePairingOffer } from './pairing/pairing-offer-requests'
import { desktopRuntimeRpcOptions } from './desktop-runtime-rpc-options'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

function createRelayServer(userDataPath: string, now?: () => number): OrcaRuntimeRpcServer {
  const server = new OrcaRuntimeRpcServer({
    methods: STATUS_METHODS,
    runtime: new OrcaRuntimeService(),
    userDataPath,
    ...desktopRuntimeRpcOptions(true, userDataPath, {}),
    wsPort: 0
  })
  server.setMobileRelayPairingProvider({
    createPairingRelay: async (relayDeviceId) => ({
      relay: {
        v: 1,
        directorUrl: 'https://relay.example.com',
        cellUrl: 'https://cell.example.com',
        assignmentEpoch: 7,
        relayHostId: 'AbCdEf0123_-xyZ9',
        inviteToken: 'A'.repeat(43),
        inviteExpiresAt: Date.parse('2026-11-07T12:01:00Z'),
        e2eeFraming: 2
      },
      binding: {
        relayHostId: 'AbCdEf0123_-xyZ9',
        relayDeviceId,
        ownerIdentityKey: 'user\0profile\0org'
      },
      now
    }),
    onDeviceRevokeQueued: vi.fn(),
    getEndpoints: vi.fn(),
    provisionRelay: vi.fn()
  })
  return server
}

describe('Relay pairing without a direct address', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-07T12:00:00Z'))
    onTestFinished(() => {
      vi.useRealTimers()
    })
  })

  it('keeps the listener on loopback through pairing, authentication and relaunch', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-rpc-'))
    onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
    const server = createRelayServer(userDataPath)
    await server.start()
    try {
      expect(server.getBoundWebSocketHost()).toBe('127.0.0.1')
      const offer = await requestMobilePairingOffer(server, {
        address: '192.168.1.24',
        localPath: false,
        offerTtlMs: 600_000
      })
      if (!offer.available) {
        throw new Error('Relay pairing unavailable')
      }
      expect(offer.endpoint).toBeNull()
      expect(new URL(server.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')
      const code = parsePairingCode(offer.pairingUrl)
      if (!code) {
        throw new Error('Invalid pairing code')
      }
      await expect(
        sendRemoteRuntimeRequestOnSocket(
          pairedRuntimeConnectionFromOffer(code),
          'status.get',
          { probe: true },
          5_000
        )
      ).resolves.toMatchObject({ ok: true })
      expect(server.getDeviceRegistry()?.getDevice(offer.deviceId)).toMatchObject({
        lastSeenAt: Date.now(),
        pairingReach: 'relay'
      })
    } finally {
      await server.stop()
    }

    const relaunched = createRelayServer(userDataPath)
    await relaunched.start()
    try {
      expect(new URL(relaunched.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')
    } finally {
      await relaunched.stop()
    }
  })

  // #31799: on a wrong clock the relay connected but no phone could be paired.
  it('mints an offer whose invite only the server clock accepts', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-rpc-'))
    onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
    const serverNow = Date.now()
    vi.setSystemTime(serverNow + 20 * 60_000)
    const server = createRelayServer(userDataPath, () => serverNow)
    await server.start()
    try {
      const offer = await requestMobilePairingOffer(server, { offerTtlMs: 600_000 })
      vi.setSystemTime(serverNow)
      expect(offer.available && parsePairingCode(offer.pairingUrl)?.relay?.relayHostId).toBe(
        'AbCdEf0123_-xyZ9'
      )
    } finally {
      await server.stop()
    }
  })
})
