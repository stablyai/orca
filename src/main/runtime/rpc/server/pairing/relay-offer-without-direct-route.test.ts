// A Relay offer with no direct route to advertise must not widen the listener for it (#36632, #53751).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'
import { createOwnerPairingOffer } from './pairing-offer-requests'
import type * as PairingNetworkInterfaces from './network/pairing-network-interfaces'

// A machine with no usable interface (offline, or every address filtered): no direct candidate.
vi.mock('./network/pairing-network-interfaces', async (importOriginal) => ({
  ...(await importOriginal<typeof PairingNetworkInterfaces>()),
  getDefaultPairingAddress: async () => null
}))

const RELAY_HOST_ID = 'relayHostId00001'
const NOW = 1_800_000_000_000
const INVITE_EXPIRES_AT = NOW + 60_000

describe('a Relay offer with no direct route', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('mints the Relay offer and keeps an unpinned server listening on loopback', async () => {
    // Only Date: the offer schema checks invite expiry against now; server timers stay real.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-offer-no-route-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    server.setMobileRelayPairingProvider({
      createPairingRelay: async (relayDeviceId) => ({
        relay: {
          v: 1,
          directorUrl: 'https://director.example.com',
          cellUrl: 'https://cell.example.com',
          assignmentEpoch: 1,
          relayHostId: RELAY_HOST_ID,
          inviteToken: 'A'.repeat(43),
          e2eeFraming: 2,
          inviteExpiresAt: INVITE_EXPIRES_AT
        },
        binding: {
          relayHostId: RELAY_HOST_ID,
          relayDeviceId,
          ownerIdentityKey: 'owner',
          inviteExpiresAt: INVITE_EXPIRES_AT
        }
      }),
      onDeviceRevokeQueued: () => {},
      getEndpoints: async () => {
        throw new Error('unused')
      },
      provisionRelay: async () => {
        throw new Error('unused')
      }
    })
    const noRouteLookup = async (): Promise<null> => null
    try {
      expect(new URL(server.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')
      const relayOffer = await createOwnerPairingOffer(
        server,
        { scope: 'mobile', relay: true },
        noRouteLookup
      )
      expect(relayOffer).toMatchObject({
        available: true,
        endpoint: null,
        connectionMode: 'automatic'
      })
      // Nothing was advertised, so nothing was exposed: still loopback only.
      expect(new URL(server.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')

      // The phone is stored as Relay-only and connects: the next launch still binds loopback.
      const registry = server.getDeviceRegistry()!
      const [phone] = registry.listPendingDevices('mobile')
      expect(phone?.pairingReach).toBe('relay')
      registry.updateLastSeen(phone!.deviceId)
      await server.stop()
      const restarted = new OrcaRuntimeRpcServer({
        runtime: new OrcaRuntimeService(),
        userDataPath,
        enableWebSocket: true,
        wsPort: 0
      })
      await restarted.start()
      try {
        expect(restarted.getBoundWebSocketHost()).toBe('127.0.0.1')
        expect(restarted.getDeviceRegistry()!.listDevices()[0]?.pairingReach).toBe('relay')
      } finally {
        await restarted.stop()
      }

      // A network pairing of the same phone widens it, and a launch after that binds every interface.
      const reopened = new OrcaRuntimeRpcServer({
        runtime: new OrcaRuntimeService(),
        userDataPath,
        enableWebSocket: true,
        wsPort: 0
      })
      await reopened.start()
      try {
        const reopenedRegistry = reopened.getDeviceRegistry()!
        reopenedRegistry.updateLastSeen(
          reopenedRegistry.addDevice('LAN phone', 'mobile', 'network').deviceId
        )
      } finally {
        await reopened.stop()
      }
      const widened = new OrcaRuntimeRpcServer({
        runtime: new OrcaRuntimeService(),
        userDataPath,
        enableWebSocket: true,
        wsPort: 0
      })
      await widened.start()
      try {
        expect(widened.getBoundWebSocketHost()).toBe('0.0.0.0')
      } finally {
        await widened.stop()
      }
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
