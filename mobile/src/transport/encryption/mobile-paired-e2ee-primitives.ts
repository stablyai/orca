import nacl from 'tweetnacl'
import type { PairedE2EEPrimitives } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-primitives'
import { derivePairedE2EEV2KeySchedule } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-v2-key-schedule'
import { NOBLE_MLKEM768 } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-mlkem768'
import {
  decodeBase64Bytes,
  decodeCanonicalBase64Bytes,
  encodeBase64Bytes
} from './base64-byte-codec'
import { pairedE2EENativeCodec } from './paired-e2ee-native-codec'
import * as e2ee from './e2ee'

const TEXT_DECODER = new TextDecoder()

export function decodeMobileCanonicalBase64(value: string): Uint8Array | null {
  const native = pairedE2EENativeCodec()
  return native ? native.decodeBase64(value) : decodeCanonicalBase64Bytes(value)
}

// Resolve per call so partial e2ee mocks remain loadable in transport tests.
export const MOBILE_PAIRED_E2EE_PRIMITIVES: PairedE2EEPrimitives = {
  generateKeyPair: () => {
    const nativeGenerate = pairedE2EENativeCodec()?.generateBoxKeyPair
    if (nativeGenerate) {
      try {
        return nativeGenerate()
      } catch {
        // Fall through to JS Curve25519 if native keypair binding fails at runtime.
      }
    }
    return e2ee.generateKeyPair()
  },
  deriveSharedKey: (ourSecretKey, peerPublicKey) =>
    e2ee.deriveSharedKey(ourSecretKey, peerPublicKey),
  randomBytes: (length) => e2ee.randomBytes(length),
  encodeBase64: (bytes) => pairedE2EENativeCodec()?.encodeBase64(bytes) ?? encodeBase64Bytes(bytes),
  decodeBase64: (value) => pairedE2EENativeCodec()?.decodeBase64(value) ?? decodeBase64Bytes(value),
  publicKeyFromBase64: (value) => e2ee.publicKeyFromBase64(value),
  publicKeyToBase64: (key) => e2ee.publicKeyToBase64(key),
  sealLegacyText: (plaintext, sharedKey) => e2ee.encrypt(plaintext, sharedKey),
  openLegacyText: (frame, sharedKey) => e2ee.decrypt(frame, sharedKey),
  sealLegacyBinary: (plaintext, sharedKey) => e2ee.encryptBytes(plaintext, sharedKey),
  openLegacyBinary: (frame, sharedKey) => e2ee.decryptBytes(frame, sharedKey),
  openSecretbox: (box, nonce, key) => {
    const native = pairedE2EENativeCodec()
    return native ? native.openSecretbox(box, nonce, key) : nacl.secretbox.open(box, nonce, key)
  },
  sealSecretbox: (message, nonce, key) => {
    const native = pairedE2EENativeCodec()
    return native ? native.sealSecretbox(message, nonce, key) : nacl.secretbox(message, nonce, key)
  },
  decodeCanonicalBase64: decodeMobileCanonicalBase64,
  decodeUtf8: (bytes) => pairedE2EENativeCodec()?.decodeUtf8(bytes) ?? TEXT_DECODER.decode(bytes),
  deriveV2KeySchedule: derivePairedE2EEV2KeySchedule,
  mlKem768: NOBLE_MLKEM768
}
