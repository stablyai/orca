import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import nacl from 'tweetnacl'
import type { WebSocket } from 'ws'
import { DeviceRegistry } from '../server/pairing/device-registry'
import type { BotShareDeviceStore } from '../server/pairing/bot-share-device-store'
import {
  encodeDeviceProofMessage,
  type DeviceProofPurpose
} from '../../../../shared/remote-runtime/pairing/device-key-proof'
import { generateKeyPair } from '../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { SimulatedMobileE2EEV2Peer } from '../../mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer'
import {
  MobileSocketWiring,
  type AuthenticatedMobileSocket,
  type MobileSocketTransport,
  type MobileSocketTransportMetadata
} from './mobile-socket-wiring'

import type { MobileAccessAuthority } from './mobile-socket-access'

export class FakeSocket {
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

export const desktop = generateKeyPair()

export function sign(
  key: nacl.SignKeyPair,
  purpose: DeviceProofPurpose,
  transcriptHashB64: string
) {
  const message = encodeDeviceProofMessage(purpose, Buffer.from(transcriptHashB64, 'base64'))
  return Buffer.from(nacl.sign.detached(message, key.secretKey)).toString('base64')
}

export function harness(
  registry: DeviceRegistry,
  metadata?: MobileSocketTransportMetadata,
  botShareDevices?: BotShareDeviceStore,
  mobileAccess?: MobileAccessAuthority
) {
  const transport = new FakeTransport()
  const ready: AuthenticatedMobileSocket[] = []
  const wiring = new MobileSocketWiring({
    deviceRegistry: registry,
    mobileAccess,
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

export function freshRegistry(): DeviceRegistry {
  return new DeviceRegistry(mkdtempSync(join(tmpdir(), 'orca-device-key-')))
}
