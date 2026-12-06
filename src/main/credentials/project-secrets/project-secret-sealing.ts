import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'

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

/** Atomically writes a secret-bindings file with owner-only permissions (0o700 dir, 0o600 exclusive temp file) without sync fs. */
export async function writePrivateSecretStoreFile(
  targetPath: string,
  contents: string
): Promise<void> {
  const dir = path.dirname(targetPath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await fs.chmod(dir, 0o700).catch(() => undefined)
  }
  const tmpPath = `${targetPath}.${crypto.randomUUID()}.tmp`
  try {
    const handle = await fs.open(tmpPath, 'wx', 0o600)
    try {
      await handle.writeFile(contents, 'utf8')
      if (process.platform !== 'win32') {
        await handle.chmod(0o600)
      }
    } finally {
      await handle.close()
    }
    await fs.rename(tmpPath, targetPath)
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}
