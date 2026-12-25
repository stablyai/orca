// The owner's real socket wiring under one teammate's Relay link after another, with the network stood
// in: each link's socket holds what it is sent until the test lets it through.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import type { WebSocket } from 'ws'
import { createPairedE2EEClientHandshake } from '../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { generateKeyPair } from '../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { NODE_RELAY_CLIENT_PLATFORM } from '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { PairedE2EEV2PhysicalChannel } from '../../../../shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { RelayLinkLanesClient } from '../../../../shared/remote-runtime/relay/client/relay-link-lanes-client'
import { signInOnLane } from '../../../../shared/remote-runtime/control/shared-host-lane-sign-in'
import { MobileSocketWiring, type MobileSocketTransport } from '../mobile/mobile-socket-wiring'
import { BotShareDeviceStore } from '../server/pairing/bot-share-device-store'
import { DeviceRegistry } from '../server/pairing/device-registry'

const RELAY_HOST_ID = 'AbCdEf0123_-xyZ9'

export type ShareDevice = { deviceId: string; key: nacl.SignKeyPair }
type Sender = Parameters<ConstructorParameters<typeof MobileSocketWiring>[0]['onText']>[3]

export function startShareHostWiring(cleanups: (() => void)[], takesLanes = () => true) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-share-lanes-'))
  const host = generateKeyPair()
  const hostPublicKeyB64 = Buffer.from(host.publicKey).toString('base64')
  const shares = new BotShareDeviceStore(userDataPath, () => true)
  /** How each share's connection sends binary answers of its own accord, by device. */
  const senders = new Map<string, Sender>()
  /** Binary on a signed-in socket that no lane took. */
  const unknownBinary: Uint8Array[] = []
  const wiring = new MobileSocketWiring({
    deviceRegistry: new DeviceRegistry(userDataPath),
    botShareDevices: shares,
    e2eeKeypair: { ...host, publicKeyB64: hostPublicKeyB64 },
    takesLanes,
    onText: ({ device }, plaintext, reply, sendBinary) => {
      senders.set(device.deviceId, sendBinary)
      reply(plaintext)
    },
    onBinary: (_socket, bytes) => void unknownBinary.push(bytes),
    onClose: () => {}
  })
  cleanups.push(() => {
    wiring.dispose()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const share = async (botId: string, accountId: string): Promise<ShareDevice> => {
    const key = nacl.sign.keyPair()
    const devicePublicKeyB64 = Buffer.from(key.publicKey).toString('base64')
    const { deviceId } = await shares.add({
      botId,
      accountId,
      scope: 'runtime',
      devicePublicKeyB64
    })
    return { deviceId, key }
  }
  const credentialOf = ({ deviceId, key }: ShareDevice) => ({
    kind: 'device-key' as const,
    deviceId,
    sign: async (message: Uint8Array) => nacl.sign.detached(message, key.secretKey)
  })

  const openLink = (device: ShareDevice) => {
    let toHost: Parameters<MobileSocketTransport['onMessage']>[0] = () => {}
    let onHostClose: Parameters<MobileSocketTransport['onConnectionClose']>[0] = () => {}
    const inFlight: { frame: string | Uint8Array; bytes: number }[] = []
    const network = { holds: false }
    const events: { signedIn: boolean; closed: number | null } = { signedIn: false, closed: null }
    const socket = {
      OPEN: 1,
      readyState: 1,
      get bufferedAmount() {
        return inFlight.reduce((total, { bytes }) => total + bytes, 0)
      },
      send: (frame: string | Buffer) => {
        const data = typeof frame === 'string' ? frame : new Uint8Array(frame)
        if (network.holds) {
          inFlight.push({ frame: data, bytes: data.length })
        } else {
          void channel.handleMessage(data)
        }
      },
      close: (code: number) => {
        events.closed = code
        socket.readyState = 3
        onHostClose(null, hostSocket, false)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring only sends, closes and reads OPEN/readyState/bufferedAmount.
    const hostSocket = socket as unknown as WebSocket
    wiring.attachTransport(
      {
        onMessage: (handler) => void (toHost = handler),
        onConnectionClose: (handler) => void (onHostClose = handler),
        setClientId: () => {},
        terminateClientConnections: () => 0
      },
      () => ({
        transport: 'relay',
        relayHostId: RELAY_HOST_ID,
        relayDeviceId: device.deviceId,
        basisConnId: 'basis',
        credentialKind: 'resume'
      })
    )
    const { primitives, decodeBinary, inflateFrame } = NODE_RELAY_CLIENT_PLATFORM
    const channel = new PairedE2EEV2PhysicalChannel({
      handshake: createPairedE2EEClientHandshake({
        primitives,
        hostPublicKeyB64,
        framing: 'v2',
        transport: 'relay',
        relayHostId: RELAY_HOST_ID
      }),
      socket: {
        OPEN: 1,
        readyState: 1,
        bufferedAmount: 0,
        send: (frame) => toHost(frame, () => {}, hostSocket)
      },
      credential: credentialOf(device),
      decodeBinary,
      inflateFrame,
      onAuthenticated: () => void (events.signedIn = true),
      onText: () => {},
      onBinary: (bytes) => void lanes.deliver(bytes),
      onError: () => {}
    })
    const lanes = new RelayLinkLanesClient(
      (frame) => channel.sendBinary(frame),
      () => 0
    )
    channel.start()

    /** A lane signed in on as `signer`, noting what arrives in order: a text, or a binary's length. */
    const signIn = (signer: ShareDevice, onFailed: () => void = () => {}) => {
      const lane: { signedIn: boolean; failed: string | null; received: (string | number)[] } = {
        signedIn: false,
        failed: null,
        received: []
      }
      const { channel: opened, start } = signInOnLane(
        lanes,
        {
          connection: {
            endpoint: 'orca-relay:test',
            hostPublicKeyB64,
            pairedDeviceId: signer.deviceId,
            credential: credentialOf(signer)
          },
          relayHostId: RELAY_HOST_ID,
          platform: NODE_RELAY_CLIENT_PLATFORM
        },
        [],
        {
          onTransportOpen: () => {},
          onAuthenticating: () => {},
          onAuthenticated: () => void (lane.signedIn = true),
          onText: (text) => void lane.received.push(text),
          onBinary: (bytes) => void lane.received.push(bytes.byteLength),
          onAnswer: () => {},
          onFailed: (error) => {
            lane.failed = error.message
            onFailed()
          }
        }
      )
      start()
      return Object.assign(lane, {
        call: opened.sendText,
        sendBinary: opened.sendBinary,
        state: opened.state,
        close: opened.close
      })
    }
    return {
      events,
      signIn,
      /** The link's end, as its lanes hear of it. */
      endLanes: () => lanes.closeAll(1006, ''),
      /** A lane with nothing behind it: whatever a modified client does with one. */
      openRaw: () => {
        const raw: { closed: number | null } = { closed: null }
        const lane = lanes.open({
          onMessage: () => {},
          onClose: (code) => void (raw.closed = code)
        })
        return Object.assign(raw, { send: lane.send, close: lane.close })
      },
      call: (text: string) => channel.sendText(text),
      sendFrame: (frame: Uint8Array) => channel.sendBinary(frame),
      network,
      /** Lets the oldest frames through until `bytes` have gone, as a slow link would. */
      letThrough: (bytes: number) => {
        for (let left = bytes; left > 0 && inFlight.length > 0;) {
          const { frame, bytes: size } = inFlight.shift()!
          left -= size
          void channel.handleMessage(frame)
        }
      }
    }
  }
  return { wiring, share, openLink, senders, unknownBinary }
}
