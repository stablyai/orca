import * as ExpoCrypto from 'expo-crypto'

// Uses OS CSPRNG via getRandomValues (avoids getRandomBytes's __DEV__ Math.random fallback on Bridgeless).
export function randomSecureBytes(length: number): Uint8Array<ArrayBuffer> {
  return ExpoCrypto.getRandomValues(new Uint8Array(length))
}
