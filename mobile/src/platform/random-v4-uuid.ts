import * as ExpoCrypto from 'expo-crypto'

// Hermes and insecure iOS custom-scheme pages lack randomUUID; fall back to native CSPRNG UUID.
export function randomV4Uuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return ExpoCrypto.randomUUID()
}
