import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'

const RELAY_HOST_ID = 'relayHostId00001'
const NOW = 1_800_000_000_000

function makeRelayInvite(relayDeviceId: string) {
  const inviteExpiresAt = Date.now() + 60_000
  return {
    relay: {
      v: 1 as const,
      directorUrl: 'https://director.example.com',
      cellUrl: 'https://cell.example.com',
      assignmentEpoch: 1,
      relayHostId: RELAY_HOST_ID,
      inviteToken: 'A'.repeat(43),
      e2eeFraming: 2 as const,
      inviteExpiresAt
    },
    binding: {
      relayHostId: RELAY_HOST_ID,
      relayDeviceId,
      ownerIdentityKey: 'owner',
      inviteExpiresAt
    }
  }
}

describe('automatic mobile Relay pairing persistence', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps a reused Relay offer across the reuse margin and never revokes a phone that pairs mid-mint', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-pairing-reuse-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      pinnedBindHost: '127.0.0.1'
    })
    await server.start()
    try {
      const revokedDeviceIds: string[] = []
      let onMintStarted: ((deviceId: string) => void) | null = null
      server.setMobileRelayPairingProvider({
        createPairingRelay: async (relayDeviceId) => {
          onMintStarted?.(relayDeviceId)
          return makeRelayInvite(relayDeviceId)
        },
        onDeviceRevokeQueued: (item) => {
          revokedDeviceIds.push(item.relayDeviceId)
        },
        getEndpoints: async () => {
          throw new Error('unused')
        },
        provisionRelay: async () => {
          throw new Error('unused')
        }
      })

      // Mint an offer with a 120s TTL; at +59s it has 61s left (just above the 60s reuse margin).
      const initial = await server.createMobilePairingOffer({
        connectionMode: 'automatic',
        offerTtlMs: 120_000,
        exposure: 'as-bound'
      })
      expect(initial).toMatchObject({ available: true, connectionMode: 'automatic' })
      const deviceId = initial.available ? initial.deviceId : ''

      // Advance across the 60s reuse margin while the reused Relay invite is minting.
      vi.setSystemTime(NOW + 59_000)
      onMintStarted = () => vi.setSystemTime(NOW + 61_000)
      const reminted = await server.createMobilePairingOffer({
        connectionMode: 'automatic',
        offerTtlMs: 120_000,
        exposure: 'as-bound'
      })
      expect(reminted).toMatchObject({ available: true, connectionMode: 'automatic', deviceId })
      expect(revokedDeviceIds).toEqual([])

      // If a phone authenticates mid-mint, the stale mint must not queue revocation for that phone.
      vi.setSystemTime(NOW + 50_000)
      onMintStarted = (id) => {
        server.getDeviceRegistry()?.updateLastSeen(id)
      }
      const pairedMidMint = await server.createMobilePairingOffer({
        connectionMode: 'automatic',
        offerTtlMs: 120_000,
        exposure: 'as-bound'
      })
      expect(pairedMidMint).toMatchObject({
        available: false,
        reason: 'relay_mint_failed',
        relayFailure: { code: 'relay_request_superseded' }
      })
      expect(revokedDeviceIds).toEqual([])
      expect(server.getRelayRevokeOutbox().pendingFor('owner', RELAY_HOST_ID)).toEqual([])
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
