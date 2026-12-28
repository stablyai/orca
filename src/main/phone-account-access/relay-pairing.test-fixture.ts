// Relay as pairing asks it for an invite; tests connect directly, so nothing else of it is used.
import type { MobileRelayPairingProvider } from '../runtime/rpc/server/runtime-rpc-pairing-types'

export const relayPairingStandIn: MobileRelayPairingProvider = {
  createPairingRelay: async (relayDeviceId) => {
    const inviteExpiresAt = Date.now() + 5 * 60_000
    return {
      relay: {
        v: 1,
        directorUrl: 'https://director.example.com',
        cellUrl: 'https://cell.example.com',
        assignmentEpoch: 1,
        relayHostId: 'relayHostId00001',
        inviteToken: 'A'.repeat(43),
        e2eeFraming: 2,
        inviteExpiresAt
      },
      binding: {
        relayHostId: 'relayHostId00001',
        relayDeviceId,
        ownerIdentityKey: 'owner',
        inviteExpiresAt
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
