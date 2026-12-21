import { readFile } from 'node:fs/promises'
import { getSecretStore } from '../../shared/secure-storage/secret-store'

export type SavedCredentialUnreadable =
  /** Desktop safeStorage and orcad host keys cannot decrypt each other's files in ~/.orca. */
  'sealed-elsewhere' | 'unreadable'

export type SavedCredentialFile = {
  path: string
  envelopePrefix: string
  /** Accept legacy files that have no envelope metadata to inspect. */
  legacyRaw?: boolean
}

// Orcad can report encryption available before its host key is loaded; probe actual use.
function secretStoreWorks(): boolean {
  try {
    const store = getSecretStore()
    return (
      store.decryptString(store.encryptString('orca-secret-store-probe')) ===
      'orca-secret-store-probe'
    )
  } catch {
    return false
  }
}

/** Rejects malformed base64 before it can be mistaken for a foreign sealed credential. */
function sealedPayload(text: string, envelopePrefix: string): Buffer | null {
  const sealedPrefix = `${envelopePrefix}encrypted:`
  if (!text.startsWith(sealedPrefix)) {
    return null
  }
  const payload = text.slice(sealedPrefix.length).trim()
  const cipher = Buffer.from(payload, 'base64')
  return cipher.length > 0 && cipher.toString('base64') === payload ? cipher : null
}

/** Whether the file is intact but encrypted, which holds even when this host has no working secret store. */
export async function isSavedCredentialSealed(file: SavedCredentialFile): Promise<boolean> {
  const text = await readFile(file.path, 'utf8').catch(() => '')
  return sealedPayload(text, file.envelopePrefix) !== null
}

/** Read disk to see other-app rewrites; stay silent because Settings polls this. */
export async function savedCredentialUnreadable(
  file: SavedCredentialFile
): Promise<SavedCredentialUnreadable | undefined> {
  let text: string
  try {
    text = await readFile(file.path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    return 'unreadable'
  }
  if (!text.startsWith(file.envelopePrefix)) {
    return file.legacyRaw ? undefined : 'unreadable'
  }
  if (text.startsWith(`${file.envelopePrefix}plaintext:`)) {
    return undefined
  }
  const cipher = sealedPayload(text, file.envelopePrefix)
  if (!cipher) {
    return 'unreadable'
  }
  const secretStore = getSecretStore()
  if (!secretStore.isEncryptionAvailable() || !secretStoreWorks()) {
    return 'unreadable'
  }
  try {
    secretStore.decryptString(cipher)
    return undefined
  } catch {
    // Classify decryption failure as foreign only after checking format and store health.
    return 'sealed-elsewhere'
  }
}

/** Prevent paired clients from overwriting credentials sealed by another local Orca app. */
export function refuseCredentialSealedElsewhere(credentialName: string): never {
  throw new Error(
    `The ${credentialName} on this computer was saved by another Orca app here, which this one cannot read. Change it in that app, or forget it here first.`
  )
}
