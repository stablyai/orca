import nacl from 'tweetnacl'
import { encodeDeviceProofMessage } from '../../../src/shared/remote-runtime/pairing/device-key-proof'
import {
  decodeCanonicalBase64Bytes,
  encodeBase64Bytes
} from '../transport/encryption/base64-byte-codec'
import { randomBytes } from '../transport/encryption/e2ee'

export const MIGRATED_DEVICE_TOKEN_PREFIX = 'migrated:'

export type MobileDeviceKeyPair = {
  publicKeyB64: string
  secretKeyB64: string
}

export function migratedDeviceTokenFor(deviceId: string): string {
  return `${MIGRATED_DEVICE_TOKEN_PREFIX}${deviceId}`
}

export function isMigratedDeviceToken(token: string): boolean {
  return token.startsWith(MIGRATED_DEVICE_TOKEN_PREFIX)
}

export function clientIdForStoredToken(deviceToken: string): string {
  return isMigratedDeviceToken(deviceToken)
    ? deviceToken.slice(MIGRATED_DEVICE_TOKEN_PREFIX.length)
    : deviceToken
}

export function generateMobileDeviceKeyPair(): MobileDeviceKeyPair {
  // Using randomBytes() from e2ee guarantees ExpoCrypto PRNG seeding on Hermes.
  const pair = nacl.sign.keyPair.fromSeed(randomBytes(nacl.sign.seedLength))
  return {
    publicKeyB64: encodeBase64Bytes(new Uint8Array(pair.publicKey)),
    secretKeyB64: encodeBase64Bytes(new Uint8Array(pair.secretKey))
  }
}

export function signMobileDeviceProof(
  secretKeyB64: string,
  purpose: 'register' | 'auth',
  transcriptHashB64: string
): string {
  const secretKey = decodeCanonicalBase64Bytes(secretKeyB64)
  const transcriptHash = decodeCanonicalBase64Bytes(transcriptHashB64)
  if (!secretKey || secretKey.byteLength !== nacl.sign.secretKeyLength) {
    throw new Error('Invalid mobile Ed25519 secret key')
  }
  if (!transcriptHash || transcriptHash.byteLength !== 32) {
    throw new Error('Invalid E2EE v2 transcript hash')
  }
  const message = encodeDeviceProofMessage(purpose, transcriptHash)
  const signature = nacl.sign.detached(new Uint8Array(message), new Uint8Array(secretKey))
  return encodeBase64Bytes(new Uint8Array(signature))
}
