import nacl from 'tweetnacl'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake,
  type MobileE2EETransport,
  type MobileE2EEV2Hello,
  type MobileE2EEV2Ready
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import {
  openMobileE2EEV2Frame,
  sealMobileE2EEV2Frame
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'
import { deriveSharedKey } from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from '../../../../../shared/remote-runtime/e2ee/node/mobile-e2ee-v2-node-key-schedule'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'

const TEXT_DECODER = new TextDecoder()

const BASE64_DECODE_TABLE = new Int8Array(128).fill(-1)
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let index = 0; index < alphabet.length; index++) {
    BASE64_DECODE_TABLE[alphabet.charCodeAt(index)] = index
  }
}

const MOBILE_E2EE_V2_FRAME_OVERHEAD_BYTES = 82
export const MAX_MOBILE_E2EE_V2_TEXT_FRAME_BASE64_CHARACTERS =
  Math.ceil((REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES + MOBILE_E2EE_V2_FRAME_OVERHEAD_BYTES) / 3) * 4

export type DesktopMobileE2EEV2Context = {
  transport: MobileE2EETransport
  relayHostId?: string
}

export class DesktopMobileE2EEV2Session {
  private inboundCounter = 0n
  private outboundCounter = 0n

  private constructor(
    readonly ready: MobileE2EEV2Ready,
    readonly transcriptHashB64: string,
    private readonly mobileToDesktopKey: Uint8Array,
    private readonly desktopToMobileKey: Uint8Array,
    private readonly sessionId: Uint8Array
  ) {}

  static create(args: {
    hello: unknown
    serverSecretKey: Uint8Array
    expectedContext: DesktopMobileE2EEV2Context
    randomBytes?: (length: number) => Uint8Array
  }): DesktopMobileE2EEV2Session | null {
    if (!hasExpectedContext(args.hello, args.expectedContext)) {
      return null
    }
    const hello = args.hello as MobileE2EEV2Hello
    const serverKeys = nacl.box.keyPair.fromSecretKey(args.serverSecretKey)
    const randomBytes = args.randomBytes ?? ((length: number) => nacl.randomBytes(length))
    const ready: MobileE2EEV2Ready = {
      type: 'e2ee_ready',
      v: 2,
      desktopPublicKeyB64: Buffer.from(serverKeys.publicKey).toString('base64'),
      clientNonceB64: hello.clientNonceB64,
      desktopNonceB64: Buffer.from(randomBytes(32)).toString('base64'),
      selection: { framing: 2, payloadKinds: ['text', 'binary'] },
      context: hello.context
    }
    const handshake = validateMobileE2EEV2Handshake(hello, ready)
    if (!handshake) {
      return null
    }
    const sharedSecret = deriveSharedKey(args.serverSecretKey, handshake.clientPublicKey)
    const schedule = deriveMobileE2EEV2KeySchedule({
      sharedSecret,
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    })
    return new DesktopMobileE2EEV2Session(
      ready,
      Buffer.from(schedule.transcriptHash).toString('base64'),
      schedule.mobileToDesktopKey,
      schedule.desktopToMobileKey,
      schedule.sessionId
    )
  }

  openText(frameB64: string): string | null {
    const frame = decodeCanonicalBase64(frameB64, MAX_MOBILE_E2EE_V2_TEXT_FRAME_BASE64_CHARACTERS)
    if (!frame) {
      return null
    }
    const plaintext = this.open(frame, 'text')
    return plaintext ? TEXT_DECODER.decode(plaintext) : null
  }

  openBinary(frame: Uint8Array): Uint8Array | null {
    return this.open(frame, 'binary')
  }

  sealText(plaintext: string): string {
    const sealed = this.seal(Buffer.from(plaintext, 'utf8'), 'text')
    return Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength).toString('base64')
  }

  sealBinary(plaintext: Uint8Array): Uint8Array {
    return this.seal(plaintext, 'binary')
  }

  private open(frame: Uint8Array, payloadKind: 'text' | 'binary'): Uint8Array | null {
    const plaintext = openMobileE2EEV2Frame({
      frame,
      key: this.mobileToDesktopKey,
      sessionId: this.sessionId,
      direction: 'mobile-to-desktop',
      payloadKind,
      expectedCounter: this.inboundCounter
    })
    if (plaintext) {
      this.inboundCounter++
    }
    return plaintext
  }

  private seal(plaintext: Uint8Array, payloadKind: 'text' | 'binary'): Uint8Array {
    const frame = sealMobileE2EEV2Frame({
      payload: plaintext,
      key: this.desktopToMobileKey,
      sessionId: this.sessionId,
      direction: 'desktop-to-mobile',
      payloadKind,
      counter: this.outboundCounter
    })
    this.outboundCounter++
    return frame
  }
}

function hasExpectedContext(
  hello: unknown,
  expected: DesktopMobileE2EEV2Context
): hello is MobileE2EEV2Hello {
  if (typeof hello !== 'object' || hello === null || !('context' in hello)) {
    return false
  }
  const context = (hello as { context?: unknown }).context
  if (typeof context !== 'object' || context === null) {
    return false
  }
  const candidate = context as { transport?: unknown; relayHostId?: unknown }
  return (
    candidate.transport === expected.transport && candidate.relayHostId === expected.relayHostId
  )
}

function decodeCanonicalBase64(value: string, maxEncodedCharacters: number): Uint8Array | null {
  const len = value.length
  if (len > maxEncodedCharacters || (len & 3) !== 0) {
    return null
  }
  if (len === 0) {
    return new Uint8Array(0)
  }
  const padding = value.charCodeAt(len - 1) === 61 ? (value.charCodeAt(len - 2) === 61 ? 2 : 1) : 0
  const dataLen = len - padding
  for (let index = 0; index < dataLen; index++) {
    const code = value.charCodeAt(index)
    if (code >= 128 || BASE64_DECODE_TABLE[code]! < 0) {
      return null
    }
  }
  if (padding > 0) {
    const lastSextet = BASE64_DECODE_TABLE[value.charCodeAt(dataLen - 1)]!
    if ((lastSextet & (padding === 2 ? 0x0f : 0x03)) !== 0) {
      return null
    }
  }
  const bytes = Buffer.from(value, 'base64')
  return bytes.byteLength === (len >> 2) * 3 - padding ? bytes : null
}
