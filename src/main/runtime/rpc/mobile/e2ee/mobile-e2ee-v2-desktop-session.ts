import { ml_kem768 } from '@noble/post-quantum/ml-kem'
import nacl from 'tweetnacl'
import {
  MLKEM768_PUBLIC_KEY_BYTES,
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake,
  type MobileE2EETransport,
  type MobileE2EEV2Cipher,
  type MobileE2EEV2Hello,
  type MobileE2EEV2Ready
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import {
  openMobileE2EEV2Frame,
  sealMobileE2EEV2Frame
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'
import { deriveSharedKey } from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from '../../../../../shared/remote-runtime/e2ee/node/mobile-e2ee-v2-node-key-schedule'
import {
  decodeNodeCanonicalBase64,
  openNodeAes256Gcm,
  sealNodeAes256Gcm
} from '../../../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES,
  REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES
} from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'

const TEXT_DECODER = new TextDecoder()

export const MAX_MOBILE_E2EE_V2_TEXT_FRAME_BASE64_CHARACTERS =
  Math.ceil(
    (REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES + REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES) / 3
  ) * 4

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
    private readonly sessionId: Uint8Array,
    private readonly cipher: MobileE2EEV2Cipher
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
    const offeredCiphers = Array.isArray(hello.capabilities?.ciphers)
      ? hello.capabilities.ciphers
      : undefined
    const selectedCipher: MobileE2EEV2Cipher | undefined = offeredCiphers
      ? offeredCiphers.includes('aes-256-gcm')
        ? 'aes-256-gcm'
        : 'xsalsa20-poly1305'
      : undefined
    const kem = encapsulateOfferedKem(hello)
    if (kem === 'invalid') {
      return null
    }
    const ready: MobileE2EEV2Ready = {
      type: 'e2ee_ready',
      v: 2,
      desktopPublicKeyB64: Buffer.from(serverKeys.publicKey).toString('base64'),
      clientNonceB64: hello.clientNonceB64,
      desktopNonceB64: Buffer.from(randomBytes(32)).toString('base64'),
      ...(kem ? { kemCiphertextB64: Buffer.from(kem.cipherText).toString('base64') } : {}),
      selection: {
        framing: 2,
        payloadKinds: ['text', 'binary'],
        ...(selectedCipher ? { cipher: selectedCipher } : {}),
        ...(kem ? { kem: 'mlkem768-x25519' as const } : {})
      },
      context: hello.context
    }
    const handshake = validateMobileE2EEV2Handshake(hello, ready)
    if (!handshake) {
      return null
    }
    const sharedSecret = deriveSharedKey(args.serverSecretKey, handshake.clientPublicKey)
    const schedule = deriveMobileE2EEV2KeySchedule({
      sharedSecret,
      kemSharedSecret: kem?.sharedSecret,
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    })
    return new DesktopMobileE2EEV2Session(
      ready,
      Buffer.from(schedule.transcriptHash).toString('base64'),
      schedule.mobileToDesktopKey,
      schedule.desktopToMobileKey,
      schedule.sessionId,
      selectedCipher ?? 'xsalsa20-poly1305'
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
      expectedCounter: this.inboundCounter,
      cipher: this.cipher,
      openAes256Gcm: openNodeAes256Gcm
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
      counter: this.outboundCounter,
      cipher: this.cipher,
      sealAes256Gcm: sealNodeAes256Gcm
    })
    this.outboundCounter++
    return frame
  }
}

// Null: classical v2. 'invalid': malformed offer; validation would reject the hello anyway.
function encapsulateOfferedKem(
  hello: MobileE2EEV2Hello
): { cipherText: Uint8Array; sharedSecret: Uint8Array } | null | 'invalid' {
  if (!('clientKemPublicKeyB64' in hello)) {
    return null
  }
  const publicKey =
    typeof hello.clientKemPublicKeyB64 === 'string'
      ? decodeNodeCanonicalBase64(hello.clientKemPublicKeyB64)
      : null
  if (!publicKey || publicKey.byteLength !== MLKEM768_PUBLIC_KEY_BYTES) {
    return 'invalid'
  }
  try {
    return ml_kem768.encapsulate(new Uint8Array(publicKey))
  } catch {
    // FIPS 203 modulus check rejects non-canonical encapsulation keys.
    return 'invalid'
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
  return decodeNodeCanonicalBase64(value, maxEncodedCharacters)
}
