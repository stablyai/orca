import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '#shared/secure-storage/secret-store'
import { stageCredentialFile } from '../credential-file-io'

/** Returns the host SecretStore only when real OS-keychain or host-key encryption is active (rejects Linux basic_text). */
export function requireEncryptedSecretStore(): SecretStore {
  if (!hasSecretStore()) {
    throw new Error('Host secret storage is not initialized')
  }
  const store = getSecretStore()
  const sealing = store.describeSealing?.()
  if (!store.isEncryptionAvailable() || !sealing || sealing.kind === 'none') {
    throw new Error(
      (sealing?.kind === 'none' ? sealing.reason : store.describeProtectionGap()) ??
        'Host secret encryption is unavailable'
    )
  }
  return store
}

export async function sealProjectSecretString(plainText: string): Promise<string> {
  const store = requireEncryptedSecretStore()
  const cipher = store.encryptStringAsync
    ? await store.encryptStringAsync(plainText)
    : store.encryptString(plainText)
  return cipher.toString('base64')
}

export function unsealProjectSecretString(cipherB64: string): string {
  const store = requireEncryptedSecretStore()
  return store.decryptString(Buffer.from(cipherB64, 'base64'))
}

export async function unsealProjectSecretStringAsync(cipherB64: string): Promise<string> {
  const store = requireEncryptedSecretStore()
  const bytes = Buffer.from(cipherB64, 'base64')
  return store.decryptStringAsync ? store.decryptStringAsync(bytes) : store.decryptString(bytes)
}

/** Atomically writes a secret-bindings file with owner-only POSIX modes / Windows DACLs and fsync without sync fs. */
export async function writePrivateSecretStoreFile(
  targetPath: string,
  contents: string
): Promise<void> {
  await stageCredentialFile(targetPath, contents, { createDirectory: true, durable: true })
}
