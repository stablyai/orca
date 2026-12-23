import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import type { WebSocket } from 'ws'
import { describe, expect, it, vi } from 'vitest'
import {
  encodeDeviceProofMessage,
  sanitizeDeviceLabel,
  type DeviceProofPurpose
} from '../../../../shared/remote-runtime/pairing/device-key-proof'
import { DeviceRegistry } from '../server/pairing/device-registry'
import { isSupersededMobileTokenRow } from '../server/pairing/device-entry'
import { RuntimeRpcMobileDevices } from '../server/runtime-rpc-mobile-devices'
import { RuntimeRpcPairing } from '../server/runtime-rpc-pairing'
import {
  BOT_SHARE_DEVICES_FILENAME,
  DEVICE_REGISTRY_FILENAME
} from '../server/pairing/mobile-pairing-files'
import { BotShareDeviceStore } from '../server/pairing/bot-share-device-store'
import { botSharedWithAccount } from '../../../bots/team-share/bot-share-access'
import type { Bot } from '../../../../shared/bot-types'
import { SimulatedMobileE2EEV2Peer } from '../../mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer'
import { registerSocketDeviceKey } from '../server/runtime-rpc-device-key-registration'
import { generateKeyPair } from '../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { createPairedE2EEClientHandshake } from '../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  setSharedHosts,
  sharedHostConnection,
  sharedHostEnvironment
} from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { keptSharedHostRegistry } from '../../../bots/shared-with-me/shared-bot-host-key'
import type {
  SharedBotHostEntry,
  SharedBotHostStore
} from '../../../bots/shared-with-me/shared-bot-host-store'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  MobileSocketWiring,
  type AuthenticatedMobileSocket,
  type MobileSocketTransport,
  type MobileSocketTransportMetadata
} from './mobile-socket-wiring'

class FakeSocket {
  readonly OPEN = 1
  readyState = this.OPEN
  bufferedAmount = 0
  readonly sent: (string | Buffer)[] = []
  readonly send = vi.fn((data: string | Buffer) => this.sent.push(data))
  readonly close = vi.fn()
  readonly terminate = vi.fn()
}

class FakeTransport implements MobileSocketTransport {
  private messageHandler: Parameters<MobileSocketTransport['onMessage']>[0] | null = null
  readonly setClientId = vi.fn()
  readonly terminateClientConnections = vi.fn(() => 0)
  onMessage(handler: Parameters<MobileSocketTransport['onMessage']>[0]): void {
    this.messageHandler = handler
  }
  onConnectionClose(): void {}
  receive(ws: FakeSocket, message: string): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring only sends, closes and reads OPEN/readyState/bufferedAmount.
    this.messageHandler?.(message, vi.fn(), ws as unknown as WebSocket)
  }
}

const desktop = generateKeyPair()

function sign(key: nacl.SignKeyPair, purpose: DeviceProofPurpose, transcriptHashB64: string) {
  const message = encodeDeviceProofMessage(purpose, Buffer.from(transcriptHashB64, 'base64'))
  return Buffer.from(nacl.sign.detached(message, key.secretKey)).toString('base64')
}

function harness(
  registry: DeviceRegistry,
  metadata?: MobileSocketTransportMetadata,
  botShareDevices?: BotShareDeviceStore
) {
  const transport = new FakeTransport()
  const ready: AuthenticatedMobileSocket[] = []
  const wiring = new MobileSocketWiring({
    deviceRegistry: registry,
    ...(botShareDevices ? { botShareDevices } : {}),
    e2eeKeypair: {
      publicKey: desktop.publicKey,
      secretKey: desktop.secretKey,
      publicKeyB64: Buffer.from(desktop.publicKey).toString('base64')
    },
    onText: vi.fn(),
    onBinary: vi.fn(),
    onClose: vi.fn(),
    onReady: (socket) => ready.push(socket)
  })
  wiring.attachTransport(transport, () => metadata ?? { transport: 'direct' })

  /** Opens a direct v2 socket and sends `auth(transcriptHashB64)`; returns the decoded verdict. */
  function connect(auth: (transcriptHashB64: string) => Record<string, unknown>) {
    const ws = new FakeSocket()
    const peer = new SimulatedMobileE2EEV2Peer(
      nacl.box.keyPair(),
      desktop.publicKey,
      metadata?.transport === 'relay' ? metadata.relayHostId : null
    )
    transport.receive(ws, JSON.stringify(peer.hello))
    expect(peer.acceptReady(JSON.parse(String(ws.sent[0])))).toBe(true)
    const transcriptHashB64 = peer.transcriptHashB64
    transport.receive(
      ws,
      peer.sealText(
        JSON.stringify({ type: 'e2ee_auth', v: 2, transcriptHashB64, ...auth(transcriptHashB64) })
      )
    )
    const reply = ws.sent[1] ? JSON.parse(peer.openText(String(ws.sent[1]))!) : null
    return { ws, peer, transcriptHashB64, reply, socket: ready.at(-1) }
  }
  return { connect, ready, transport, wiring }
}

function freshRegistry(): DeviceRegistry {
  return new DeviceRegistry(mkdtempSync(join(tmpdir(), 'orca-device-key-')))
}

describe('device-key authentication (host)', () => {
  it.each([
    'Mobile 10/28/2026',
    'Mobile 8.12.2026 г.',
    'Mobile R8/10/28',
    'Mobile AP ۱۴۰۵-۰۸-۰۶',
    'uNkNoWn',
    'ANDROID'
  ])(
    'refreshes only its own generic mobile label (%s) monotonically without altering credentials',
    (label) => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-device-label-'))
      const registry = new DeviceRegistry(dir)
      const ticket = registry.addDevice(label, 'mobile')
      const key = nacl.sign.keyPair()
      const publicKey = Buffer.from(key.publicKey).toString('base64')
      const fork = registry.forkDeviceKey(ticket.deviceId, publicKey, label)
      const { connect } = harness(registry)
      const keyed = connect((hash) => ({
        deviceId: fork.deviceId,
        deviceProofB64: sign(key, 'auth', hash)
      }))
      const onPairedDevicesChanged = vi.fn()
      registry.setOnPairedDevicesChanged(onPairedDevicesChanged)
      const onMobileRegistered = vi.fn()
      const submit = (signer: nacl.SignKeyPair, deviceLabel: string) =>
        registerSocketDeviceKey(
          registry,
          keyed.socket!,
          {
            devicePublicKeyB64: Buffer.from(signer.publicKey).toString('base64'),
            deviceProofB64: sign(signer, 'register', keyed.transcriptHashB64),
            deviceLabel
          },
          onMobileRegistered
        )

      // Security boundary: another valid Ed25519 keypair cannot register or rename this socket's row.
      expect(() => submit(nacl.sign.keyPair(), 'Other phone')).toThrow('bad_proof')
      expect(registry.getDevice(fork.deviceId)?.name).toBe(label)

      const before = new DeviceRegistry(dir).getDevice(fork.deviceId)
      submit(key, 'Orca Mobile')
      expect(registry.getDevice(fork.deviceId)?.name).toBe(label)
      expect(onPairedDevicesChanged).not.toHaveBeenCalled()

      if (label !== 'ANDROID') {
        submit(key, 'iPad')
        expect(onPairedDevicesChanged).toHaveBeenCalledTimes(1)
        expect(onPairedDevicesChanged).toHaveBeenCalledWith({ labelOnly: true })
        expect(registry.getDevice(fork.deviceId)?.name).toBe('iPad')
        // Persistence is deferred onto the sighting flush rather than written inline.
        expect(new DeviceRegistry(dir).getDevice(fork.deviceId)?.name).toBe(label)
        registry.flushPendingLastSeen()
        expect(new DeviceRegistry(dir).getDevice(fork.deviceId)?.name).toBe('iPad')
        onPairedDevicesChanged.mockClear()
        submit(key, 'Unknown')
        expect(registry.getDevice(fork.deviceId)?.name).toBe('iPad')
        expect(onPairedDevicesChanged).not.toHaveBeenCalled()
      }

      submit(key, 'CC’s iPad\u202e\u0007')
      expect(onPairedDevicesChanged).toHaveBeenCalledTimes(1)
      expect(onPairedDevicesChanged).toHaveBeenCalledWith({ labelOnly: true })
      expect(onMobileRegistered).not.toHaveBeenCalled()
      expect(registry.getDevice(fork.deviceId)?.name).toBe('CC’s iPad')
      registry.flushPendingLastSeen()
      expect(new DeviceRegistry(dir).getDevice(fork.deviceId)).toEqual({
        ...before,
        name: 'CC’s iPad',
        lastSeenAt: expect.any(Number)
      })

      onPairedDevicesChanged.mockClear()
      submit(key, 'iPhone')
      expect(registry.getDevice(fork.deviceId)?.name).toBe('CC’s iPad')
      expect(onPairedDevicesChanged).not.toHaveBeenCalled()
    }
  )

  it('sanitizes device labels without leaving a lone surrogate', () => {
    expect(sanitizeDeviceLabel(`${'a'.repeat(63)}\u{1F600}tail`, 'fallback')).toBe('a'.repeat(63))
    expect(sanitizeDeviceLabel('Pixel\uD83D 9\uDE00', 'fallback')).toBe('Pixel 9')
    expect(sanitizeDeviceLabel('\uD83D', 'fallback')).toBe('fallback')
    expect(sanitizeDeviceLabel('CC\u2019s \u{1F600} iPad', 'fallback')).toBe(
      'CC\u2019s \u{1F600} iPad'
    )
  })

  it('preserves numeric custom mobile names and keeps runtime device-key rows non-refreshable', () => {
    const registry = freshRegistry()
    const mobileOffer = registry.addDevice('Mobile 2', 'mobile')
    const mobileKey = nacl.sign.keyPair()
    const mobilePub = Buffer.from(mobileKey.publicKey).toString('base64')
    const mobileFork = registry.forkDeviceKey(mobileOffer.deviceId, mobilePub, 'Mobile 2')
    const { connect } = harness(registry)
    const keyedMobile = connect((hash) => ({
      deviceId: mobileFork.deviceId,
      deviceProofB64: sign(mobileKey, 'auth', hash)
    }))
    registerSocketDeviceKey(registry, keyedMobile.socket!, {
      devicePublicKeyB64: mobilePub,
      deviceProofB64: sign(mobileKey, 'register', keyedMobile.transcriptHashB64),
      deviceLabel: 'iPhone'
    })
    expect(registry.getDevice(mobileFork.deviceId)?.name).toBe('Mobile 2')

    const runtimeOffer = registry.addDevice('Mobile 10/28/2026', 'runtime')
    const runtimeKey = nacl.sign.keyPair()
    const runtimePub = Buffer.from(runtimeKey.publicKey).toString('base64')
    const runtimeFork = registry.forkDeviceKey(
      runtimeOffer.deviceId,
      runtimePub,
      'Mobile 10/28/2026'
    )
    const keyedRuntime = connect((hash) => ({
      deviceId: runtimeFork.deviceId,
      deviceProofB64: sign(runtimeKey, 'auth', hash)
    }))
    expect(() =>
      registerSocketDeviceKey(registry, keyedRuntime.socket!, {
        devicePublicKeyB64: runtimePub,
        deviceProofB64: sign(runtimeKey, 'register', keyedRuntime.transcriptHashB64),
        deviceLabel: 'Desktop'
      })
    ).toThrow('device_already_keyed')
  })

  it('forks a pre-ticket token row per installation, then authenticates the key and keeps the token working', () => {
    // Rows paired before single-use tickets may be shared by several installations.
    const dir = mkdtempSync(join(tmpdir(), 'orca-device-key-'))
    const legacy = {
      deviceId: 'legacy-phone',
      name: 'Phone',
      token: 'legacy-token',
      scope: 'mobile' as const,
      pairedAt: 1,
      lastSeenAt: 2
    }
    writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), JSON.stringify([legacy]))
    const registry = new DeviceRegistry(dir)
    const { connect } = harness(registry)

    const migrating = connect(() => ({ deviceToken: legacy.token }))
    expect(migrating.reply).toMatchObject({ type: 'e2ee_authenticated' })
    const key = nacl.sign.keyPair()
    const params = {
      devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64'),
      deviceProofB64: sign(key, 'register', migrating.transcriptHashB64),
      deviceLabel: 'Pixel‮ evil\u0007'
    }
    const forked = registerSocketDeviceKey(registry, migrating.socket!, params)
    // A lost reply retried with the same key returns the same row.
    expect(registerSocketDeviceKey(registry, migrating.socket!, params)).toEqual(forked)
    expect(registry.getDevice(forked.deviceId)).toMatchObject({
      credentialKind: 'device-key',
      forkedFrom: legacy.deviceId,
      name: 'Pixel evil',
      scope: 'mobile'
    })
    expect(registry.getDevice(forked.deviceId)?.token).toBeUndefined()

    const keyed = connect((hash) => ({
      deviceId: forked.deviceId,
      deviceProofB64: sign(key, 'auth', hash)
    }))
    expect(keyed.reply).toMatchObject({ type: 'e2ee_authenticated' })
    expect(keyed.socket?.device).toMatchObject({
      deviceId: forked.deviceId,
      clientId: forked.deviceId,
      callerFingerprint: migrating.socket!.device.callerFingerprint
    })
    expect(keyed.socket?.device.deviceToken).toBeUndefined()

    // Another installation holding the same token is unaffected and forks its own row.
    const other = connect(() => ({ deviceToken: legacy.token }))
    expect(other.reply).toMatchObject({ type: 'e2ee_authenticated' })
    const otherKey = nacl.sign.keyPair()
    const otherFork = registerSocketDeviceKey(registry, other.socket!, {
      devicePublicKeyB64: Buffer.from(otherKey.publicKey).toString('base64'),
      deviceProofB64: sign(otherKey, 'register', other.transcriptHashB64)
    })
    expect(otherFork.deviceId).not.toBe(forked.deviceId)

    registry.rotatePendingDevice('New QR', 'mobile')
    expect(
      connect((keyedHash) => ({
        deviceId: forked.deviceId,
        deviceProofB64: sign(key, 'auth', keyedHash)
      })).reply
    ).toMatchObject({ type: 'e2ee_authenticated' })
    expect(registry.validateToken(legacy.token)?.deviceId).toBe(legacy.deviceId)
  })

  it('retires a ticket row once its saved-key fork signs in', () => {
    const registry = freshRegistry()
    const ticket = registry.addDevice('Browser', 'runtime')
    const { connect } = harness(registry)
    const migrating = connect(() => ({ deviceToken: ticket.token }))
    const key = nacl.sign.keyPair()
    const forked = registerSocketDeviceKey(registry, migrating.socket!, {
      devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64'),
      deviceProofB64: sign(key, 'register', migrating.transcriptHashB64)
    })
    expect(registry.validateToken(ticket.token)?.deviceId).toBe(ticket.deviceId)

    const keyed = connect((hash) => ({
      deviceId: forked.deviceId,
      deviceProofB64: sign(key, 'auth', hash)
    }))
    expect(keyed.reply).toMatchObject({ type: 'e2ee_authenticated' })
    expect(registry.validateToken(ticket.token)).toBeNull()
    expect(connect(() => ({ deviceToken: ticket.token })).reply).not.toMatchObject({
      type: 'e2ee_authenticated'
    })
  })

  it('refuses a keyed row presented with a token, a replayed proof and a wrong-purpose proof', () => {
    const registry = freshRegistry()
    const legacy = registry.addDevice('Phone', 'mobile')
    const { connect } = harness(registry)
    const migrating = connect(() => ({ deviceToken: legacy.token }))
    const key = nacl.sign.keyPair()
    const devicePublicKeyB64 = Buffer.from(key.publicKey).toString('base64')
    expect(() =>
      registerSocketDeviceKey(registry, migrating.socket!, {
        devicePublicKeyB64,
        deviceProofB64: sign(key, 'auth', migrating.transcriptHashB64)
      })
    ).toThrow('bad_proof')
    const forked = registerSocketDeviceKey(registry, migrating.socket!, {
      devicePublicKeyB64,
      deviceProofB64: sign(key, 'register', migrating.transcriptHashB64)
    })

    const first = connect((hash) => ({
      deviceId: forked.deviceId,
      deviceProofB64: sign(key, 'auth', hash)
    }))
    expect(first.reply).toMatchObject({ type: 'e2ee_authenticated' })
    const replayedProof = sign(key, 'auth', first.transcriptHashB64)
    const replay = connect(() => ({ deviceId: forked.deviceId, deviceProofB64: replayedProof }))
    expect(replay.reply).toEqual({ type: 'e2ee_error', error: { code: 'bad_proof' } })
    expect(replay.ws.close).toHaveBeenCalledWith(4001, 'Invalid e2ee_auth')

    const mixed = connect((hash) => ({
      deviceId: forked.deviceId,
      deviceProofB64: sign(key, 'auth', hash),
      deviceToken: legacy.token
    }))
    expect(mixed.reply).toEqual({ type: 'e2ee_error', error: { code: 'bad_auth' } })
  })

  it("accepts a fork over its token row's Relay binding and refuses other bindings without a revocation verdict", () => {
    const registry = freshRegistry()
    const legacy = registry.addDevice('Phone', 'mobile')
    const stranger = registry.addDevice('Other phone', 'mobile')
    const key = nacl.sign.keyPair()
    const forked = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(key.publicKey).toString('base64'),
      'Phone'
    )
    const relay = (relayDeviceId: string): MobileSocketTransportMetadata => ({
      transport: 'relay',
      relayHostId: 'AbCdEf0123_-xyZ9',
      relayDeviceId,
      basisConnId: 'basis',
      credentialKind: 'resume'
    })
    const keyAuth = (hash: string) => ({
      deviceId: forked.deviceId,
      deviceProofB64: sign(key, 'auth', hash)
    })
    expect(harness(registry, relay(legacy.deviceId)).connect(keyAuth).reply).toMatchObject({
      type: 'e2ee_authenticated'
    })
    expect(harness(registry, relay(stranger.deviceId)).connect(keyAuth).reply).toEqual({
      type: 'e2ee_error',
      error: { code: 'unauthorized' }
    })

    registry.removeDevice(legacy.deviceId)
    for (const metadata of [undefined, relay(legacy.deviceId)]) {
      expect(harness(registry, metadata).connect(keyAuth).reply).toEqual({
        type: 'e2ee_error',
        error: { code: 'unauthorized' }
      })
    }
  })

  describe('a teammate’s share device', () => {
    const relay = (relayDeviceId: string): MobileSocketTransportMetadata => ({
      transport: 'relay',
      relayHostId: 'AbCdEf0123_-xyZ9',
      relayDeviceId,
      basisConnId: 'basis',
      credentialKind: 'resume'
    })
    const sharedWithAlice = (): Pick<Bot, 'id' | 'shares'>[] => [
      {
        id: 'bot-1',
        shares: [
          {
            kind: 'account',
            shareId: 'share-alice',
            accountId: 'acct-alice',
            email: 'alice@example.com',
            addedAt: 1
          }
        ]
      }
    ]
    // The store as the server makes it: rows stand on the bot's share list.
    const shareStore = (dir: string, bots: () => readonly Pick<Bot, 'id' | 'shares'>[]) =>
      new BotShareDeviceStore(dir, (grant) => botSharedWithAccount(bots(), grant))

    it('signs in as its one-bot grant, never as a paired device, and is cut off once removed', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-share-key-'))
      const registry = new DeviceRegistry(dir)
      const shares = shareStore(dir, sharedWithAlice)
      const key = nacl.sign.keyPair()
      const device = await shares.add({
        botId: 'bot-1',
        accountId: 'acct-alice',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
      })
      const keyAuth = (hash: string) => ({
        deviceId: device.deviceId,
        deviceProofB64: sign(key, 'auth', hash)
      })
      const { connect, transport } = harness(registry, relay(device.deviceId), shares)
      const signedIn = connect(keyAuth)
      expect(signedIn.reply).toMatchObject({ type: 'e2ee_authenticated' })
      expect(signedIn.socket?.device.botShare).toEqual({ botId: 'bot-1', accountId: 'acct-alice' })
      expect(registry.getDevice(device.deviceId)).toBeNull()
      // Relay's outer authorization for another device can't choose this one.
      expect(harness(registry, relay('someone-else'), shares).connect(keyAuth).reply).toEqual({
        type: 'e2ee_error',
        error: { code: 'unauthorized' }
      })

      await shares.remove(device.deviceId)
      transport.receive(signedIn.ws, signedIn.peer.sealText('{}'))
      expect(signedIn.ws.close).toHaveBeenCalledWith(4001, 'Unauthorized')
      expect(harness(registry, relay(device.deviceId), shares).connect(keyAuth).reply).toEqual({
        type: 'e2ee_error',
        error: { code: 'device_revoked', deviceId: device.deviceId }
      })
    })

    it('refuses a removed teammate whose device row is still on disk, every frame and every reconnect', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-share-key-'))
      const registry = new DeviceRegistry(dir)
      let bots = sharedWithAlice()
      const shares = shareStore(dir, () => bots)
      const key = nacl.sign.keyPair()
      const device = await shares.add({
        botId: 'bot-1',
        accountId: 'acct-alice',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
      })
      const keyAuth = (hash: string) => ({
        deviceId: device.deviceId,
        deviceProofB64: sign(key, 'auth', hash)
      })
      const { connect, transport } = harness(registry, relay(device.deviceId), shares)
      const signedIn = connect(keyAuth)
      expect(signedIn.reply).toMatchObject({ type: 'e2ee_authenticated' })

      // Removed from the list, while a revoke that failed (or raced an accept) left the row.
      bots = [{ id: 'bot-1', shares: [] }]
      expect(shares.get(device.deviceId)).not.toBeNull()
      transport.receive(signedIn.ws, signedIn.peer.sealText('{}'))
      expect(signedIn.ws.close).toHaveBeenCalledWith(4001, 'Unauthorized')
      expect(harness(registry, relay(device.deviceId), shares).connect(keyAuth).reply).toEqual({
        type: 'e2ee_error',
        error: { code: 'unauthorized' }
      })
    })

    it('names another teammate’s workspace from a share device by person alone, and closes when that view ends', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-share-key-'))
      const registry = new DeviceRegistry(dir)
      const shares = shareStore(dir, sharedWithAlice)
      const key = nacl.sign.keyPair()
      const device = await shares.add({
        botId: 'bot-1',
        accountId: 'acct-alice',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
      })
      const { connect, wiring } = harness(registry, undefined, shares)
      const viewing = (teammateView: unknown) => (hash: string) => ({
        deviceId: device.deviceId,
        deviceProofB64: sign(key, 'auth', hash),
        teammateView
      })

      const view = connect(viewing({ accountId: 'acct-bob' }))
      expect(view.reply).toMatchObject({ type: 'e2ee_authenticated' })
      expect(view.socket?.device.teammateView).toEqual({ accountId: 'acct-bob' })
      const own = connect((hash) => ({
        deviceId: device.deviceId,
        deviceProofB64: sign(key, 'auth', hash)
      }))
      expect(own.socket?.device.teammateView).toBeUndefined()
      for (const malformed of [{ accountId: '' }, { accountId: 'a', extra: 1 }, 'acct-bob', null]) {
        expect(connect(viewing(malformed)).reply).toEqual({
          type: 'e2ee_error',
          error: { code: 'bad_auth' }
        })
      }

      // A paired device's key never names a teammate's workspace.
      const legacy = registry.addDevice('Laptop', 'runtime')
      const migrating = connect(() => ({ deviceToken: legacy.token }))
      const paired = nacl.sign.keyPair()
      const forked = registerSocketDeviceKey(registry, migrating.socket!, {
        devicePublicKeyB64: Buffer.from(paired.publicKey).toString('base64'),
        deviceProofB64: sign(paired, 'register', migrating.transcriptHashB64)
      })
      expect(
        connect((hash) => ({
          deviceId: forked.deviceId,
          deviceProofB64: sign(paired, 'auth', hash),
          teammateView: { accountId: 'acct-bob' }
        })).reply
      ).toEqual({ type: 'e2ee_error', error: { code: 'bad_auth' } })

      wiring.closeSockets((socket) => socket.device.teammateView !== undefined)
      expect(view.ws.terminate).toHaveBeenCalled()
      expect(own.ws.terminate).not.toHaveBeenCalled()
    })

    it('lets the owner’s own paired devices name a teammate’s workspace with its agent, and no one else', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-owner-view-'))
      const registry = new DeviceRegistry(dir)
      const shares = shareStore(dir, sharedWithAlice)
      const { connect } = harness(registry, undefined, shares)
      const bobs = { accountId: 'acct-bob', botId: 'bot-1' }
      const refused = { type: 'e2ee_error', error: { code: 'bad_auth' } }
      const laptop = registry.addDevice('Laptop', 'runtime')
      const byToken = (deviceToken: string, teammateView: unknown) => () => ({
        deviceToken,
        teammateView
      })

      const signedIn = connect(byToken(laptop.token, bobs))
      expect(signedIn.reply).toMatchObject({ type: 'e2ee_authenticated' })
      expect(signedIn.socket?.device.teammateView).toEqual(bobs)
      // Not without naming the agent.
      expect(connect(byToken(laptop.token, { accountId: 'acct-bob' })).reply).toEqual(refused)
      // A phone the owner paired to the host himself is one of his devices too.
      const ownPhone = registry.addDevice('Phone', 'mobile')
      expect(connect(byToken(ownPhone.token, bobs)).reply).toMatchObject({
        type: 'e2ee_authenticated'
      })
      // Not a phone paired through the laptop.
      const [phone] = registry.upsertDelegatedMobileDevices(laptop, [
        { phoneKey: 'phone-1', name: 'Phone' }
      ])
      expect(connect(byToken(phone!.token, bobs)).reply).toEqual(refused)
      // Not a teammate's share device naming an agent: its share names it.
      const key = nacl.sign.keyPair()
      const share = await shares.add({
        botId: 'bot-1',
        accountId: 'acct-alice',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
      })
      expect(
        connect((hash) => ({
          deviceId: share.deviceId,
          deviceProofB64: sign(key, 'auth', hash),
          teammateView: bobs
        })).reply
      ).toEqual(refused)
      // The laptop's own key, once registered, names it too.
      const paired = nacl.sign.keyPair()
      const forked = registerSocketDeviceKey(registry, signedIn.socket!, {
        devicePublicKeyB64: Buffer.from(paired.publicKey).toString('base64'),
        deviceProofB64: sign(paired, 'register', signedIn.transcriptHashB64)
      })
      expect(
        connect((hash) => ({
          deviceId: forked.deviceId,
          deviceProofB64: sign(paired, 'auth', hash),
          teammateView: bobs
        })).reply
      ).toMatchObject({ type: 'e2ee_authenticated' })
    })

    it('signs a teammate’s computer in to another teammate’s workspace through its kept share', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-share-key-'))
      const shares = shareStore(dir, sharedWithAlice)
      const key = nacl.sign.keyPair()
      const device = await shares.add({
        botId: 'bot-1',
        accountId: 'acct-alice',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
      })
      const relayHostId = 'AbCdEf0123_-xyZ9'
      // Alice's computer keeps the share as Accept left it.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only these fields.
      const entry = {
        shareId: 'share-alice',
        environmentId: 'env-ivy',
        botId: 'bot-1',
        botName: 'Ivy',
        ownerName: 'Jo',
        deviceKey: {
          publicKeyB64: Buffer.from(key.publicKey).toString('base64'),
          secretKeyB64: Buffer.from(key.secretKey).toString('base64')
        },
        offer: {
          relay: { cellUrl: 'wss://cell', relayHostId, inviteToken: 'i', inviteExpiresAt: 1 },
          hostPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
          deviceId: device.deviceId
        }
      } as unknown as SharedBotHostEntry
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only list and get.
      const kept = { list: () => [entry], get: () => entry } as unknown as SharedBotHostStore
      setSharedHosts(
        keptSharedHostRegistry(
          kept,
          () => [entry],
          async () => {}
        )
      )
      try {
        const bobs = teammateViewOwner(
          personWorkspaceKey({ folderWorkspaceId: 'f1', botId: 'bot-1', accountId: 'acct-bob' })
        )
        // Not answered in-process here: the agent is hosted on Jo's computer.
        expect(isTeammateViewSelector(bobs)).toBe(false)
        expect(
          isTeammateViewSelector(
            teammateViewOwner(
              personWorkspaceKey({ folderWorkspaceId: 'f2', botId: 'own', accountId: 'acct-bob' })
            )
          )
        ).toBe(true)
        const endpoint = sharedHostEnvironment(bobs)!.endpoints[0]!
        const connection = sharedHostConnection(endpoint, undefined)!

        const { transport, ready } = harness(
          new DeviceRegistry(dir),
          {
            transport: 'relay',
            relayHostId,
            relayDeviceId: device.deviceId,
            basisConnId: 'basis',
            credentialKind: 'resume'
          },
          shares
        )
        const handshake = createPairedE2EEClientHandshake({
          primitives: NODE_PAIRED_E2EE_PRIMITIVES,
          hostPublicKeyB64: connection.hostPublicKeyB64,
          framing: 'v2',
          transport: 'relay',
          relayHostId
        })
        const ws = new FakeSocket()
        transport.receive(ws, handshake.helloText())
        expect(handshake.acceptReadyText(String(ws.sent[0]))).toBe('accepted')
        transport.receive(ws, await handshake.sealAuth(connection.credential))
        expect(
          handshake.classifyAuthReply(handshake.channel.openText(String(ws.sent[1]))!)
        ).toEqual({ kind: 'authenticated' })
        expect(ready.at(-1)?.device).toMatchObject({
          botShare: { botId: 'bot-1', accountId: 'acct-alice' },
          teammateView: { accountId: 'acct-bob' }
        })
      } finally {
        setSharedHosts(null)
      }
    })

    it('refuses a malformed row without telling the client its key is gone', () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-share-key-'))
      const key = nacl.sign.keyPair()
      const row = {
        deviceId: 'share-1',
        accountId: 'acct-alice',
        name: 'Alice',
        scope: 'mobile',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64'),
        pairedAt: 1
      }
      // No botId: a row this build can't fully read grants nothing, and is never a phone.
      writeFileSync(join(dir, BOT_SHARE_DEVICES_FILENAME), JSON.stringify({ v: 1, devices: [row] }))
      const registry = new DeviceRegistry(dir)
      const { connect } = harness(registry, undefined, shareStore(dir, sharedWithAlice))
      const refused = connect((hash) => ({
        deviceId: row.deviceId,
        deviceProofB64: sign(key, 'auth', hash)
      }))
      expect(refused.reply).toEqual({ type: 'e2ee_error', error: { code: 'registry_unavailable' } })
      expect(refused.socket).toBeUndefined()
    })
  })

  it('hides a superseded mobile token anchor and cascades revocation only when its last mobile fork is revoked', async () => {
    const registry = freshRegistry()
    const legacy = registry.addDevice('Mobile Device', 'mobile')
    expect(harness(registry).connect(() => ({ deviceToken: legacy.token })).reply).toMatchObject({
      type: 'e2ee_authenticated'
    })
    registry.setRelayBinding(legacy.deviceId, {
      relayHostId: 'host-1',
      relayDeviceId: legacy.deviceId,
      ownerIdentityKey: 'owner-1'
    })
    const keyA = nacl.sign.keyPair()
    const keyB = nacl.sign.keyPair()
    const forkA = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(keyA.publicKey).toString('base64'),
      'iPhone A'
    )
    const forkB = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(keyB.publicKey).toString('base64'),
      'iPhone B'
    )
    const allBefore = registry.listDevices()
    expect(isSupersededMobileTokenRow(registry.getDevice(legacy.deviceId)!, allBefore)).toBe(true)
    expect(isSupersededMobileTokenRow(forkA, allBefore)).toBe(false)

    // Ephemeral and runtime forks must not hide their parent anchor.
    const runtimeAnchor = registry.addDevice('Web', 'runtime')
    registry.forkDeviceKey(
      runtimeAnchor.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'Web browser'
    )
    expect(
      isSupersededMobileTokenRow(
        registry.getDevice(runtimeAnchor.deviceId)!,
        registry.listDevices()
      )
    ).toBe(false)

    const revokedRelayBindings: string[] = []
    const terminatedIds: string[] = []
    class TestMobileDevices extends RuntimeRpcMobileDevices {
      constructor(reg: DeviceRegistry, userDataPath: string) {
        super({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises mobile device listing/revocation.
          runtime: {
            forgetClientNavigationState: vi.fn(),
            configureNotificationDismissalStore: vi.fn()
          } as never,
          userDataPath,
          methods: []
        })
        this.deviceRegistry = reg
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal socket wiring stub for terminateDeviceConnections.
        this.mobileSocketWiring = {
          terminateDeviceConnections: (id: string) => terminatedIds.push(id)
        } as never
      }
      override queueRelayDeviceRevoke(binding: { relayDeviceId: string }): boolean {
        revokedRelayBindings.push(binding.relayDeviceId)
        return true
      }
      listPublic() {
        return this.listPairingDevices()
      }
    }

    const devices = new TestMobileDevices(
      registry,
      mkdtempSync(join(tmpdir(), 'orca-device-key-revoke-'))
    )
    const listed = devices.listPublic().devices.filter((d) => d.scope === 'mobile')
    expect(listed.map((d) => d.deviceId).sort()).toEqual([forkA.deviceId, forkB.deviceId].sort())

    // Revoking one of two forks keeps the anchor and second fork intact.
    expect(await devices.revokeMobileDevice(forkA.deviceId)).toEqual({ revoked: true })
    expect(registry.getDevice(forkA.deviceId)).toBeNull()
    expect(registry.getDevice(forkB.deviceId)).not.toBeNull()
    expect(registry.getDevice(legacy.deviceId)).not.toBeNull()
    expect(revokedRelayBindings).toEqual([])

    // Revoking the final fork cleans up the hidden mobile anchor and its Relay binding.
    expect(await devices.revokeMobileDevice(forkB.deviceId)).toEqual({ revoked: true })
    expect(registry.getDevice(forkB.deviceId)).toBeNull()
    expect(registry.getDevice(legacy.deviceId)).toBeNull()
    expect(revokedRelayBindings).toEqual([legacy.deviceId])
    expect(terminatedIds).toContain(legacy.deviceId)
  })

  it('keeps a still-authorized bearer anchor in the delegated relay roster until its ticket is retired on keyed sign-in', () => {
    const registry = freshRegistry()
    const legacy = registry.addDevice('Mobile Device', 'mobile')
    expect(harness(registry).connect(() => ({ deviceToken: legacy.token })).reply).toMatchObject({
      type: 'e2ee_authenticated'
    })
    const key = nacl.sign.keyPair()
    const fork = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(key.publicKey).toString('base64'),
      'iPhone'
    )

    class TestPairing extends RuntimeRpcPairing {
      constructor(reg: DeviceRegistry, userDataPath: string) {
        super({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises listRelayedPhones.
          runtime: {
            readMachineName: () => 'MacBook',
            configureNotificationDismissalStore: vi.fn()
          } as never,
          userDataPath,
          methods: []
        })
        this.deviceRegistry = reg
      }
      relayedKeys(): string[] {
        return (this.listRelayedPhones() ?? []).map((phone) => phone.phoneKey).sort()
      }
    }

    const pairing = new TestPairing(registry, mkdtempSync(join(tmpdir(), 'orca-relay-roster-')))

    // Immediately after registering the fork, the phone still uses its bearer socket so both IDs stay relayed.
    expect(pairing.relayedKeys()).toEqual([fork.deviceId, legacy.deviceId].sort())

    // Once the phone reconnects with its device key, the single-use ticket anchor retires and leaves the roster.
    const keyed = harness(registry).connect((hash) => ({
      deviceId: fork.deviceId,
      deviceProofB64: sign(key, 'auth', hash)
    }))
    expect(keyed.reply).toMatchObject({ type: 'e2ee_authenticated' })
    expect(registry.getDevice(legacy.deviceId)?.bearerRetired).toBe(true)
    expect(pairing.relayedKeys()).toEqual([fork.deviceId])
  })
})
