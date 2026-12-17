import { requireOptionalNativeModule } from 'expo-modules-core'

export type OrcaSecretKeysModule = {
  /** True when a strong biometric or (API 30+) the device credential can unlock a secret. */
  canAuthenticate(): boolean
  /** Encrypts and stores the secret; prompts for authentication first. */
  storeSecret(id: string, value: string, promptTitle: string): Promise<void>
  /** Prompts for authentication, then decrypts and returns the secret. */
  readSecret(id: string, promptTitle: string, destination: string): Promise<string>
  /** Removes the ciphertext and its Keystore key. */
  deleteSecret(id: string): Promise<void>
}

/** Null off Android and in a binary built before the module existed. */
export const OrcaSecretKeys = requireOptionalNativeModule<OrcaSecretKeysModule>('OrcaSecretKeys')
