import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RelayDemandLedger } from '../../../mobile-cloud-relay/demand/relay-demand-ledger'
import { DesktopRelayService } from '../../../mobile-cloud-relay/desktop-relay-service'
import { deriveRelayHostId } from '../../../mobile-cloud-relay/director/relay-http-client'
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

  const TEAM_A = 'ada\0profile\0team-a'
  const TEAM_B = 'ada\0profile\0team-b'
  const open = async (userDataPath: string) => {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      pinnedBindHost: '127.0.0.1'
    })
    await server.start()
    return server
  }
  const startRelay = (server: OrcaRuntimeRpcServer, userDataPath: string) =>
    new DesktopRelayService({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never started, so nothing signs in.
      authConfig: {} as ConstructorParameters<typeof DesktopRelayService>[0]['authConfig'],
      userDataPath,
      appVersion: '1.0.0',
      runtimeRpc: server,
      onStatus: () => {}
    })

  it('keeps a phone’s pairing through a change of team, and never for another account or profile', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-team-switch-'))
    const server = await open(userDataPath)
    try {
      const registry = server.getDeviceRegistry()!
      const outbox = server.getRelayRevokeOutbox()
      const { deviceId } = registry.addDevice('Phone', 'mobile')
      const binding = { relayHostId: RELAY_HOST_ID, relayDeviceId: deviceId }
      await server.setRelayDeviceBinding(deviceId, { ...binding, ownerIdentityKey: TEAM_A })
      const ledger = new RelayDemandLedger({
        deviceRegistry: registry,
        revokeOutbox: outbox,
        relayHostId: RELAY_HOST_ID
      })
      expect(
        [TEAM_A, TEAM_B, 'ada\0profile\0', 'bob\0profile\0team-a', 'ada\0other\0team-a'].map(
          (key) => ledger.hasDemand(key)
        )
      ).toEqual([true, true, true, false, false])

      // The phone renews its access under the other team: Relay keeps one entry for both.
      await server.setRelayDeviceBinding(deviceId, { ...binding, ownerIdentityKey: TEAM_B })
      expect(outbox.pendingFor(TEAM_A, RELAY_HOST_ID)).toEqual([])
      await server.setRelayDeviceBinding(deviceId, {
        ...binding,
        ownerIdentityKey: 'bob\0profile\0team-b'
      })
      expect(outbox.pendingFor(TEAM_A, RELAY_HOST_ID)).toHaveLength(1)
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('sends a removed phone’s removal under any team, and drops one for a phone still paired', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-leftover-revoke-'))
    let server = await open(userDataPath)
    try {
      const relayHostId = deriveRelayHostId(server.getE2EEKeypair()!.publicKey)
      const paired = server.getDeviceRegistry()!.addDevice('Phone', 'mobile').deviceId
      const queue = (relayDeviceId: string) =>
        server
          .getRelayRevokeOutbox()
          .enqueue({ relayHostId, relayDeviceId, ownerIdentityKey: TEAM_A })
      const pending = (team: string) =>
        server
          .getRelayRevokeOutbox()
          .pendingFor(team, relayHostId)
          .map((item) => item.relayDeviceId)
      await server.setRelayDeviceBinding(paired, {
        relayHostId,
        relayDeviceId: paired,
        ownerIdentityKey: TEAM_B
      })
      queue(paired)
      queue('removed-phone')
      startRelay(server, userDataPath)
      expect(pending(TEAM_B)).toEqual(['removed-phone'])

      // A list that can't be read says nothing of who is paired: only the same team's go, as before.
      queue(paired)
      await server.stop()
      writeFileSync(join(userDataPath, 'bot-share-devices.json'), '{')
      server = await open(userDataPath)
      startRelay(server, userDataPath)
      expect(pending(TEAM_B)).toEqual([])
      expect(pending(TEAM_A)).toEqual(['removed-phone'])
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('holds a removal back from other teams while its phone is still paired, until it is removed', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-halfway-revoke-'))
    let server = await open(userDataPath)
    try {
      const relayHostId = deriveRelayHostId(server.getE2EEKeypair()!.publicKey)
      const { deviceId } = server.getDeviceRegistry()!.addDevice('Phone', 'mobile')
      const binding = { relayHostId, relayDeviceId: deviceId, ownerIdentityKey: TEAM_A }
      // An older build stopped between queueing the old pairing and saving the new one.
      await server.setRelayDeviceBinding(deviceId, binding)
      server.getRelayRevokeOutbox().enqueue(binding)
      await server.stop()
      server = await open(userDataPath)
      startRelay(server, userDataPath)
      const outbox = server.getRelayRevokeOutbox()
      expect(outbox.pendingFor(TEAM_B, relayHostId)).toEqual([])
      expect(outbox.pendingFor(TEAM_A, relayHostId)).toHaveLength(1)

      expect((await server.revokeMobileDevice(deviceId)).revoked).toBe(true)
      expect(outbox.pendingFor(TEAM_B, relayHostId)).toHaveLength(1)
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('makes a mail share lasting again that an older build overwrote with an invite', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-overwritten-share-'))
    let server = await open(userDataPath)
    try {
      const relayHostId = deriveRelayHostId(server.getE2EEKeypair()!.publicKey)
      const { deviceId } = await server.getBotShareDevices()!.add({
        botId: 'bot',
        accountId: 'bob',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.alloc(32, 7).toString('base64')
      })
      const binding = { relayHostId, relayDeviceId: deviceId }
      const invite = { ...binding, ownerIdentityKey: TEAM_B, inviteExpiresAt: 1 }
      await server.setRelayDeviceBinding(deviceId, invite)
      server.getRelayRevokeOutbox().enqueue({ ...binding, ownerIdentityKey: TEAM_A })
      await server.stop()

      server = await open(userDataPath)
      const shares = server.getBotShareDevices()!
      const save = vi.spyOn(shares, 'setRelayBinding').mockRejectedValueOnce(new Error('disk full'))
      startRelay(server, userDataPath)
      await vi.waitFor(() => expect(save).toHaveBeenCalled())
      await server.stop()

      // Not saved that time: the next start still knows.
      server = await open(userDataPath)
      startRelay(server, userDataPath)
      expect(server.getRelayRevokeOutbox().pendingFor(TEAM_A, relayHostId)).toEqual([])
      await vi.waitFor(() =>
        expect(server.getBotShareDevices()!.get(deviceId)?.relayBinding).toEqual({
          ...binding,
          ownerIdentityKey: TEAM_B
        })
      )
      await server.stop()
      server = await open(userDataPath)
      expect(server.getRelayRevokeOutbox().pendingFor(TEAM_A, relayHostId)).toEqual([])
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
