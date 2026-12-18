import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { decodePairingOffer } from '../../../../../shared/remote-runtime/pairing/pairing'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../../startup/quit/host-shutdown-state'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { MobileRelayPairingProvider } from '../runtime-rpc-pairing-types'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'
import { createOwnerPairingOffer } from './pairing-offer-requests'

const RELAY_HOST_ID = 'relayHostId00001'
const NOW = 1_800_000_000_000

function readRegistryFile(userDataPath: string): unknown[] | null {
  const path = join(userDataPath, DEVICE_REGISTRY_FILENAME)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf-8')) : null
}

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

  it('writes no pending device to orca-devices.json while Relay minting is in flight or fails, and persists the minted deviceId once Relay succeeds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-pairing-persistence-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      pinnedBindHost: '127.0.0.1'
    })
    await server.start()
    try {
      let observedDevicesDuringFailure: unknown[] | null = null
      let mintError = new Error('relay_signed_out')
      server.setMobileRelayPairingProvider({
        createPairingRelay: async () => {
          // Simulates inspecting orca-devices.json or quitting mid-wait before Relay rejects.
          observedDevicesDuringFailure = readRegistryFile(userDataPath)
          throw mintError
        },
        onDeviceRevokeQueued: () => {},
        getEndpoints: async () => {
          throw new Error('unused')
        },
        provisionRelay: async () => {
          throw new Error('unused')
        }
      })

      const failed = await server.createMobilePairingOffer({
        connectionMode: 'automatic',
        exposure: 'as-bound'
      })
      expect(failed).toMatchObject({
        available: false,
        reason: 'relay_mint_failed',
        relayFailure: { code: 'relay_signed_out', stage: 'create_pairing_relay' }
      })
      expect(observedDevicesDuringFailure).toBeNull()
      expect(readRegistryFile(userDataPath)).toBeNull()
      expect(server.getDeviceRegistry()?.listDevices()).toEqual([])

      // An existing LAN offer must survive a failed switch to Relay without being rotated away.
      const localOffer = await server.createMobilePairingOffer({
        address: '127.0.0.1',
        connectionMode: 'local-only',
        exposure: 'as-bound'
      })
      expect(localOffer).toMatchObject({ available: true, connectionMode: 'local-only' })
      const localDeviceId = localOffer.available ? localOffer.deviceId : ''
      const failedAfterLocal = await server.createMobilePairingOffer({
        connectionMode: 'automatic',
        exposure: 'as-bound'
      })
      expect(failedAfterLocal).toMatchObject({ available: false, reason: 'relay_mint_failed' })
      expect(
        server
          .getDeviceRegistry()
          ?.listDevices()
          .map((d) => d.deviceId)
      ).toEqual([localDeviceId])

      // `orca pair --mobile --relay --rotate` keeps the LAN offer too and names the real cause.
      mintError = new Error('relay_control_closed_4409')
      const ownerOffer = await createOwnerPairingOffer(
        server,
        { scope: 'mobile', relay: true, rotate: true },
        async () => null
      )
      expect(ownerOffer).toMatchObject({
        available: false,
        reason: 'relay_mint_failed',
        relayFailure: { code: 'relay_control_closed_4409', stage: 'create_pairing_relay' }
      })
      expect(
        server
          .getDeviceRegistry()
          ?.listDevices()
          .map((d) => d.deviceId)
      ).toEqual([localDeviceId])

      // Once Relay succeeds, the persisted row uses the exact deviceId bound in the Relay invite.
      let mintedRelayDeviceId = ''
      server.setMobileRelayPairingProvider({
        createPairingRelay: async (relayDeviceId) => {
          mintedRelayDeviceId = relayDeviceId
          return makeRelayInvite(relayDeviceId)
        },
        onDeviceRevokeQueued: () => {},
        getEndpoints: async () => {
          throw new Error('unused')
        },
        provisionRelay: async () => {
          throw new Error('unused')
        }
      })
      const succeeded = await server.createMobilePairingOffer({
        connectionMode: 'automatic',
        exposure: 'as-bound'
      })
      expect(succeeded).toMatchObject({
        available: true,
        connectionMode: 'automatic',
        deviceId: mintedRelayDeviceId
      })
      const decoded = succeeded.available ? decodePairingOffer(succeeded.pairingUrl) : null
      expect(decoded?.pairedDeviceId).toBe(mintedRelayDeviceId)
      const persisted = server.getDeviceRegistry()?.getDevice(mintedRelayDeviceId)
      expect(persisted?.mobilePairingConnectionMode).toBe('automatic')
      expect(persisted?.relayBinding?.relayDeviceId).toBe(mintedRelayDeviceId)
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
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

  it.each(['quit', 'provider'])(
    'keeps a pending QR usable after %s interrupts a refresh',
    async (cause) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      const userDataPath = mkdtempSync(join(tmpdir(), 'orca-rpc-'))
      const server = new OrcaRuntimeRpcServer({
        runtime: new OrcaRuntimeService(),
        userDataPath,
        enableWebSocket: true,
        wsPort: 0
      })
      onTestFinished(async () => {
        clearHostQuitPending()
        await server.stop()
        rmSync(userDataPath, { recursive: true, force: true })
      })
      let interrupt = false
      const provider: MobileRelayPairingProvider = {
        createPairingRelay: async (id) => {
          if (interrupt && cause === 'quit') {
            markHostQuitPending()
          }
          return makeRelayInvite(id)
        },
        onDemandStateChanged: () => {
          if (interrupt && cause === 'provider') {
            server.setMobileRelayPairingProvider(null)
          }
        },
        onDeviceRevokeQueued: () => {},
        getEndpoints: vi.fn(),
        provisionRelay: vi.fn()
      }
      server.setMobileRelayPairingProvider(provider)
      await server.start()
      const mint = () => server.createMobilePairingOffer({ exposure: 'as-bound', reach: 'relay' })
      const first = await mint()
      if (!first.available) {
        throw new Error('Expected a pending QR')
      }
      interrupt = true
      await expect(mint()).resolves.toMatchObject({
        available: false,
        relayFailure: { code: 'relay_request_superseded' }
      })
      interrupt = false
      clearHostQuitPending()
      server.setMobileRelayPairingProvider(provider)
      await expect(mint()).resolves.toMatchObject({ available: true, deviceId: first.deviceId })
      expect(server.getRelayRevokeOutbox().pendingFor('owner', RELAY_HOST_ID)).toEqual([])
    }
  )
})
