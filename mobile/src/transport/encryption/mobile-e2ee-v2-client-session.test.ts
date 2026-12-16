import { describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake,
  type MobileE2EEV2Ready
} from '../../../../src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import {
  openMobileE2EEV2Frame,
  sealMobileE2EEV2Frame
} from '../../../../src/shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length).fill(9),
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(9)
}))

import { deriveSharedKey } from './e2ee'
import { PairedE2EEV2ClientSession } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session'
import { MOBILE_PAIRED_E2EE_PRIMITIVES } from './mobile-paired-e2ee-primitives'
import { pairedE2EENativeCodec, providePairedE2EENativeBindings } from './paired-e2ee-native-codec'
import { createPairedE2EEClientHandshake } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import {
  type MobileAccessVerifier,
  PairedE2EEAuthenticationError,
  PairedE2EEV2PhysicalChannel
} from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { derivePairedE2EEV2KeySchedule as deriveMobileE2EEV2KeySchedule } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-v2-key-schedule'
import { websocketPayloadToUint8SyncOrAsync } from './websocket-payload-bytes'

const desktop = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(1))
const client = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(2))

function setup() {
  const session = PairedE2EEV2ClientSession.create({
    primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
    desktopPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
    transport: 'relay',
    relayHostId: 'AbCdEf0123_-xyZ9',
    clientNonce: new Uint8Array(32).fill(3),
    clientKeyPair: client
  })
  const ready: MobileE2EEV2Ready = {
    type: 'e2ee_ready',
    v: 2,
    desktopPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
    clientNonceB64: session.hello.clientNonceB64,
    desktopNonceB64: Buffer.from(new Uint8Array(32).fill(4)).toString('base64'),
    selection: { framing: 2, payloadKinds: ['text', 'binary'] },
    context: session.hello.context
  }
  const handshake = validateMobileE2EEV2Handshake(session.hello, ready)
  if (!handshake) {
    throw new Error('Fixture handshake failed')
  }
  const schedule = deriveMobileE2EEV2KeySchedule({
    sharedSecret: deriveSharedKey(desktop.secretKey, client.publicKey),
    transcript: encodeMobileE2EEV2Transcript(handshake),
    clientNonce: handshake.clientNonce,
    desktopNonce: handshake.desktopNonce
  })
  return { session, ready, schedule }
}

function pairedSession() {
  const { session, ready, schedule } = setup()
  expect(session.acceptReady(ready)).toBe(true)
  return { session, schedule }
}

function desktopTextFrame(
  plaintext: string,
  schedule: ReturnType<typeof deriveMobileE2EEV2KeySchedule>,
  counter = 0n
): string {
  return Buffer.from(
    sealMobileE2EEV2Frame({
      payload: new TextEncoder().encode(plaintext),
      key: schedule.desktopToMobileKey,
      sessionId: schedule.sessionId,
      direction: 'desktop-to-mobile',
      payloadKind: 'text',
      counter
    })
  ).toString('base64')
}

function createPhysicalChannel(mobileAccess?: MobileAccessVerifier) {
  const sent: (string | Uint8Array)[] = []
  const { ready, schedule } = setup()
  const texts: string[] = []
  const errors: Error[] = []
  let authenticated = false
  const channel = new PairedE2EEV2PhysicalChannel({
    handshake: createPairedE2EEClientHandshake({
      primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
      hostPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
      framing: 'v2',
      transport: 'relay',
      relayHostId: 'AbCdEf0123_-xyZ9',
      clientNonce: new Uint8Array(32).fill(3),
      clientKeyPair: client
    }),
    socket: { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (frame) => sent.push(frame) },
    mobileAccess,
    credential: { kind: 'token', deviceToken: 'token' },
    decodeBinary: async (raw) => (raw instanceof Uint8Array ? raw : null),
    inflateFrame: () => null,
    onAuthenticated: () => {
      authenticated = true
    },
    onText: (plaintext) => texts.push(plaintext),
    onBinary: () => {},
    onError: (error) => errors.push(error)
  })
  return { channel, sent, ready, schedule, texts, errors, isAuthenticated: () => authenticated }
}

describe('mobile E2EE v2 client session', () => {
  it.each(['legacy', 'wrong-org', 'verified'])(
    'gates RPC on transcript-bound enterprise host verification (%s)',
    async (mode) => {
      const challenge = '0MsOjvXsuyjwleiCNSASug/uFkz8+rYlIfG2h2p5OPk='
      const ctx = createPhysicalChannel({
        requiresProof: () => true,
        issueProof: async (transcript) => 'phone-' + transcript,
        verifyHostProof: async (transcript, proof) =>
          transcript === challenge && proof === 'host-' + challenge,
        requestSignIn: () => {}
      })
      ctx.channel.start()
      await ctx.channel.handleMessage(JSON.stringify(ctx.ready))
      const auth = openMobileE2EEV2Frame({
        frame: new Uint8Array(Buffer.from(String(ctx.sent[1]), 'base64')),
        key: ctx.schedule.mobileToDesktopKey,
        sessionId: ctx.schedule.sessionId,
        direction: 'mobile-to-desktop',
        payloadKind: 'text',
        expectedCounter: 0n
      })
      expect(JSON.parse(new TextDecoder().decode(auth!))).toMatchObject({
        deviceToken: 'token',
        mobileAccessProof: 'phone-' + challenge
      })
      expect(ctx.channel.sendEarlyText('private')).toBe(false)
      await ctx.channel.handleMessage(
        desktopTextFrame(
          JSON.stringify({
            type: 'e2ee_authenticated',
            v: 2,
            transcriptHashB64: challenge,
            ...(mode !== 'legacy' && {
              mobileAccessVerified: true,
              mobileHostProof: mode === 'verified' ? 'host-' + challenge : 'other'
            })
          }),
          ctx.schedule
        )
      )
      expect(ctx.isAuthenticated()).toBe(mode === 'verified')
      expect(ctx.channel.sendText('private')).toBe(mode === 'verified')
      expect(ctx.errors).toHaveLength(mode === 'verified' ? 0 : 1)
    }
  )

  it('pins the desktop key and accepts the exact transcript', () => {
    const { session, ready } = setup()
    expect(session.acceptReady(ready)).toBe(true)
    expect(session.transcriptHashB64).toBe('0MsOjvXsuyjwleiCNSASug/uFkz8+rYlIfG2h2p5OPk=')
    expect(
      session.acceptReady({
        ...ready,
        desktopPublicKeyB64: Buffer.from(new Uint8Array(32).fill(8)).toString('base64')
      })
    ).toBe(false)
  })

  it('seals auth at counter zero and rejects replayed desktop frames', () => {
    const { session, schedule } = pairedSession()
    const auth = JSON.stringify({
      type: 'e2ee_auth',
      v: 2,
      transcriptHashB64: session.transcriptHashB64,
      deviceToken: 'token'
    })
    const authFrame = Buffer.from(session.sealText(auth), 'base64')
    expect(authFrame.subarray(16, 24)).toEqual(Buffer.alloc(8, 0))

    const encoded = desktopTextFrame('authenticated', schedule)
    expect(session.openText(encoded)).toBe('authenticated')
    expect(session.openText(encoded)).toBeNull()
  })

  it('fails fast on an undecryptable auth reply instead of hanging until dial timeout', async () => {
    const ctx = createPhysicalChannel()
    ctx.channel.start()
    await ctx.channel.handleMessage(JSON.stringify(ctx.ready))
    await ctx.channel.handleMessage('not-a-valid-frame')
    expect(ctx.isAuthenticated()).toBe(false)
    expect(ctx.errors.map((error) => error.message)).toEqual([
      'E2EE v2 authentication decryption failed'
    ])
  })

  it('tolerates isolated bad frames when a valid frame follows, and fails on five consecutive desynced frames', async () => {
    const ctx = createPhysicalChannel()
    ctx.channel.start()
    await ctx.channel.handleMessage(JSON.stringify(ctx.ready))
    const authAck = desktopTextFrame(
      JSON.stringify({
        type: 'e2ee_authenticated',
        v: 2,
        transcriptHashB64: Buffer.from(ctx.schedule.transcriptHash).toString('base64')
      }),
      ctx.schedule,
      0n
    )
    await ctx.channel.handleMessage(authAck)
    expect(ctx.isAuthenticated()).toBe(true)

    // Four stray frames followed by a valid frame at counter 1 must not tear down the session.
    for (let i = 0; i < 4; i++) {
      await ctx.channel.handleMessage('bad-noise')
    }
    await ctx.channel.handleMessage(desktopTextFrame('{"id":"1","ok":true}', ctx.schedule, 1n))
    expect(ctx.texts).toEqual(['{"id":"1","ok":true}'])
    expect(ctx.errors).toEqual([])

    // Once counter 2 is missed, five consecutive frames at counters 3..7 prove desync and fail the channel.
    for (let counter = 3n; counter <= 7n; counter++) {
      await ctx.channel.handleMessage(desktopTextFrame('{"ok":true}', ctx.schedule, counter))
    }
    expect(ctx.errors.map((error) => error.message)).toEqual([
      'Too many E2EE v2 decryption failures'
    ])
  })

  it('decodes sync binary payloads in one microtask and preserves FIFO order and dispose isolation for async Blobs', async () => {
    const { ready, schedule } = setup()
    const binaries: Uint8Array[] = []
    const errors: Error[] = []
    let authenticated = false
    const channel = new PairedE2EEV2PhysicalChannel({
      handshake: createPairedE2EEClientHandshake({
        primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
        hostPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
        framing: 'v2',
        transport: 'relay',
        relayHostId: 'AbCdEf0123_-xyZ9',
        clientNonce: new Uint8Array(32).fill(3),
        clientKeyPair: client
      }),
      socket: { OPEN: 1, readyState: 1, bufferedAmount: 0, send: () => {} },
      credential: { kind: 'token', deviceToken: 'token' },
      decodeBinary: websocketPayloadToUint8SyncOrAsync,
      inflateFrame: () => null,
      onAuthenticated: () => {
        authenticated = true
      },
      onText: () => {},
      onBinary: (plaintext) => binaries.push(plaintext),
      onError: (error) => errors.push(error)
    })

    const sealBinary = (bytes: Uint8Array, counter: bigint): Uint8Array =>
      sealMobileE2EEV2Frame({
        payload: bytes,
        key: schedule.desktopToMobileKey,
        sessionId: schedule.sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'binary',
        counter
      })

    channel.start()
    await channel.handleMessage(JSON.stringify(ready))
    await channel.handleMessage(
      desktopTextFrame(
        JSON.stringify({
          type: 'e2ee_authenticated',
          v: 2,
          transcriptHashB64: Buffer.from(schedule.transcriptHash).toString('base64')
        }),
        schedule,
        0n
      )
    )
    expect(authenticated).toBe(true)

    const b64Frame = sealBinary(new Uint8Array([10]), 1n)
    const p1 = channel.handleMessage({ base64: Buffer.from(b64Frame).toString('base64') })
    await Promise.resolve()
    expect(binaries).toEqual([new Uint8Array([10])])
    await p1

    const uint8Frame = sealBinary(new Uint8Array([20]), 2n)
    const p2 = channel.handleMessage(uint8Frame)
    await Promise.resolve()
    expect(binaries).toEqual([new Uint8Array([10]), new Uint8Array([20])])
    await p2

    const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
      const copy = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(copy).set(bytes)
      return copy
    }

    const arrayBufFrame = sealBinary(new Uint8Array([30]), 3n)
    const p3 = channel.handleMessage(toArrayBuffer(arrayBufFrame))
    await Promise.resolve()
    expect(binaries).toEqual([new Uint8Array([10]), new Uint8Array([20]), new Uint8Array([30])])
    await p3

    // An async Blob payload followed by a sync Uint8Array frame must deliver in strict FIFO order.
    let resolveBlob!: (buf: ArrayBuffer) => void
    const asyncBlob = {
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveBlob = resolve
        })
    }
    const blobFrame = sealBinary(new Uint8Array([40]), 4n)
    const afterBlobFrame = sealBinary(new Uint8Array([50]), 5n)
    const p4 = channel.handleMessage(asyncBlob)
    const p5 = channel.handleMessage(afterBlobFrame)
    await Promise.resolve()
    expect(binaries.length).toBe(3)
    resolveBlob(toArrayBuffer(blobFrame))
    await Promise.all([p4, p5])
    expect(binaries).toEqual([
      new Uint8Array([10]),
      new Uint8Array([20]),
      new Uint8Array([30]),
      new Uint8Array([40]),
      new Uint8Array([50])
    ])

    // Disposing while an async Blob decode is in flight must drop the late completion.
    let resolveStale!: (buf: ArrayBuffer) => void
    const staleBlob = {
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveStale = resolve
        })
    }
    const staleFrame = sealBinary(new Uint8Array([60]), 6n)
    const pendingStale = channel.handleMessage(staleBlob)
    await Promise.resolve()
    channel.dispose()
    resolveStale(toArrayBuffer(staleFrame))
    await pendingStale
    expect(binaries.length).toBe(5)
    expect(errors).toEqual([])
  })

  it('adopts native boxKeyPair ({ publicKey, secretKey }) and falls back to JS if it throws', () => {
    try {
      const pair = nacl.box.keyPair()
      const baseSodium = {
        fromBase64: (value: string) => {
          const decoded = Buffer.from(value, 'base64')
          if (decoded.toString('base64') !== value) {
            throw new Error('non-canonical')
          }
          return decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.byteLength)
        },
        toBase64: (value: ArrayBuffer) => Buffer.from(value).toString('base64'),
        secretboxOpen: (box: ArrayBuffer, nonce: ArrayBuffer, key: ArrayBuffer) => {
          const out = nacl.secretbox.open(
            new Uint8Array(box),
            new Uint8Array(nonce),
            new Uint8Array(key)
          )
          if (!out) {
            throw new Error('bad mac')
          }
          return out.slice().buffer
        },
        secretboxSeal: (message: ArrayBuffer, nonce: ArrayBuffer, key: ArrayBuffer) => {
          const out = nacl.secretbox(
            new Uint8Array(message),
            new Uint8Array(nonce),
            new Uint8Array(key)
          )
          return out.slice().buffer
        }
      }
      const stubCodec = {
        gunzip: () => new TextEncoder().encode('ok'),
        decodeUtf8: (input: Uint8Array) => new TextDecoder().decode(input),
        brotliDecompress: async () => new Uint8Array(0)
      }
      let throwOnSecondCall = false
      providePairedE2EENativeBindings(() => ({
        codec: stubCodec,
        sodium: {
          ...baseSodium,
          boxKeyPair: () => {
            if (throwOnSecondCall) {
              throw new Error('native boom')
            }
            return {
              publicKey: pair.publicKey.slice().buffer,
              secretKey: pair.secretKey.slice().buffer
            }
          }
        }
      }))
      expect(pairedE2EENativeCodec()?.generateBoxKeyPair).toBeDefined()
      const nativeGenerated = MOBILE_PAIRED_E2EE_PRIMITIVES.generateKeyPair()
      expect(nativeGenerated.publicKey).toEqual(pair.publicKey)
      expect(nativeGenerated.secretKey).toEqual(pair.secretKey)

      // Runtime throw must fall back cleanly to JS keypair generation instead of breaking connects.
      throwOnSecondCall = true
      const fallback = MOBILE_PAIRED_E2EE_PRIMITIVES.generateKeyPair()
      expect(fallback.publicKey).toHaveLength(32)
      expect(fallback.secretKey).toHaveLength(32)
    } finally {
      providePairedE2EENativeBindings(() => null)
    }
  })

  it('authenticates with device-key proof without deviceToken and exposes structured auth rejection codes', async () => {
    const { ready, schedule } = setup()
    const sent: (string | Uint8Array)[] = []
    let authenticated = false
    const errors: Error[] = []
    const handshake = createPairedE2EEClientHandshake({
      primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
      hostPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
      framing: 'v2',
      transport: 'relay',
      relayHostId: 'AbCdEf0123_-xyZ9',
      clientNonce: new Uint8Array(32).fill(3),
      clientKeyPair: client
    })
    const channel = new PairedE2EEV2PhysicalChannel({
      handshake,
      socket: {
        OPEN: 1,
        readyState: 1,
        bufferedAmount: 0,
        send: (frame) => sent.push(frame)
      },
      credential: {
        kind: 'device-key',
        deviceId: 'fork-device-1',
        signProof: (transcriptHashB64) => `proof:${transcriptHashB64}`
      },
      decodeBinary: async () => null,
      inflateFrame: () => null,
      onAuthenticated: () => {
        authenticated = true
      },
      onText: () => {},
      onBinary: () => {},
      onError: (error) => errors.push(error)
    })

    channel.start()
    await channel.handleMessage(JSON.stringify(ready))
    const transcriptHashB64 = Buffer.from(schedule.transcriptHash).toString('base64')
    expect(channel.getAuthKind()).toBe('device-key')
    expect(channel.getTranscriptHashB64()).toBe(transcriptHashB64)

    const authFrameText = sent[1]
    expect(typeof authFrameText).toBe('string')
    const authWire = openMobileE2EEV2Frame({
      frame: new Uint8Array(
        Buffer.from(typeof authFrameText === 'string' ? authFrameText : '', 'base64')
      ),
      key: schedule.mobileToDesktopKey,
      sessionId: schedule.sessionId,
      direction: 'mobile-to-desktop',
      payloadKind: 'text',
      expectedCounter: 0n
    })
    expect(authWire).not.toBeNull()
    const parsedAuth = JSON.parse(new TextDecoder().decode(authWire!))
    expect(parsedAuth).toEqual({
      type: 'e2ee_auth',
      v: 2,
      transcriptHashB64,
      deviceId: 'fork-device-1',
      deviceProofB64: `proof:${transcriptHashB64}`
    })
    expect('deviceToken' in parsedAuth).toBe(false)

    // Structured device_revoked rejection preserves error code and revoked deviceId.
    await channel.handleMessage(
      desktopTextFrame(
        JSON.stringify({
          type: 'e2ee_error',
          error: { code: 'device_revoked', deviceId: 'fork-device-1' }
        }),
        schedule,
        0n
      )
    )
    expect(authenticated).toBe(false)
    expect(errors).toHaveLength(1)
    const authError = errors[0]
    expect(authError).toBeInstanceOf(PairedE2EEAuthenticationError)
    if (authError instanceof PairedE2EEAuthenticationError) {
      expect(authError.code).toBe('device_revoked')
      expect(authError.deviceId).toBe('fork-device-1')
    }
  })
})
