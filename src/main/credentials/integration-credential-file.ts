import { chmod, readFile, rm, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { inCredentialFileOrder, stageCredentialFile } from './credential-file-io'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  unsealElectronSyncSecret
} from './electron-sync-secret-sealing'
import { isSecretUnavailableError } from './protected-secret-async-cache'
import {
  credentialDecryptionMessage,
  type IntegrationCredentialService
} from '../../shared/secure-storage/integration-credential-errors'

// Empty files mean no saved credential; keep status consistent with token reads.
export async function credentialFileHasContent(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0
  } catch {
    return false
  }
}

// Owner-only plaintext permits connections when the OS keyring is unavailable.
export async function writeEncryptedCredential(
  service: IntegrationCredentialService,
  path: string,
  value: string,
  shouldPublish?: () => boolean
): Promise<boolean> {
  if (isElectronSyncEncryptionAvailable()) {
    return await writeCredentialFileAtomic(path, await sealElectronSyncSecret(value), shouldPublish)
  }
  console.warn(
    `[${service.toLowerCase()}] secret encryption unavailable — storing credential in plaintext`
  )
  return await writeCredentialFileAtomic(path, Buffer.from(value, 'utf-8'), shouldPublish)
}

export function writeCredentialFileAtomic(
  path: string,
  data: Buffer,
  shouldPublish?: () => boolean | Promise<boolean>,
  requirePrivateWindowsFile = false
): Promise<boolean> {
  return inCredentialFileOrder(path, async () => {
    let published = false
    await stageCredentialFile(path, data, {
      syncFile: true,
      shouldPublish: async () => (published = (await shouldPublish?.()) ?? true),
      requirePrivateWindowsFile
    })
    return published
  })
}

/** Saves a credential and its entry in the account list, or neither. `saveCredential` takes the
 *  `.mutation` turn of `path` itself; the caller holds the list's registry turn. */
export async function saveCredentialWithListEntry(
  path: string,
  steps: {
    readList: () => Promise<unknown>
    saveCredential: () => Promise<void>
    /** Reads the list again: another Orca sharing this home may have changed it meanwhile. */
    saveEntry: () => Promise<void>
  }
): Promise<void> {
  await steps.readList()
  const readStored = () => inCredentialFileOrder(`${path}.mutation`, () => readStoredBytes(path))
  // Queued together, so a login unlinked in between can't be what gets put back.
  const [previous, , saved] = await Promise.all([
    readStored(),
    steps.saveCredential(),
    readStored()
  ])
  try {
    await steps.saveEntry()
  } catch (error) {
    await putBackCredential(path, previous, saved).catch((failure: NodeJS.ErrnoException) =>
      // Only the code, so nothing of the account reaches the log.
      console.warn('[credentials] putting back the previous credential failed:', failure.code)
    )
    throw error
  }
}

type StoredBytes = Buffer | null | undefined

/** The bytes as stored, null when there are none, or undefined when they can't be read. */
async function readStoredBytes(path: string): Promise<StoredBytes> {
  try {
    return await readFile(path)
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : undefined
  }
}

async function putBackCredential(
  path: string,
  previous: StoredBytes,
  saved: StoredBytes
): Promise<void> {
  await inCredentialFileOrder(`${path}.mutation`, async () => {
    // Unreadable before: the new one is the repair. Changed since: unlinked, or another Orca's.
    if (previous === undefined || !saved || !(await readStoredBytes(path))?.equals(saved)) {
      return
    }
    await (previous ? writeCredentialFileAtomic(path, previous) : rm(path, { force: true }))
  })
}

export async function restrictCredentialFileToOwner(path: string): Promise<void> {
  try {
    await chmod(path, 0o600)
  } catch {}
}

export class CredentialDecryptionError extends Error {
  constructor(service: IntegrationCredentialService) {
    super(credentialDecryptionMessage(service))
    this.name = 'CredentialDecryptionError'
  }
}

// Undecryptable ciphertext throws CredentialDecryptionError; an empty file returns null.
export async function readStoredCredentialToken(
  service: IntegrationCredentialService,
  raw: Buffer
): Promise<string | null> {
  if (raw.length === 0) {
    return null
  }

  if (isElectronSyncEncryptionAvailable()) {
    try {
      return usableToken(await unsealElectronSyncSecret(raw))
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      return readPlaintextLegacyCredential(service, raw)
    }
  }

  return readPlaintextLegacyCredential(service, raw)
}

function readPlaintextLegacyCredential(
  service: IntegrationCredentialService,
  raw: Buffer
): string | null {
  const plaintext = decodeUtf8(raw)
  // Legacy plaintext is printable UTF-8; reject ciphertext masquerading as an auth-header value.
  if (plaintext === null || hasControlCharacter(plaintext)) {
    throw new CredentialDecryptionError(service)
  }
  return usableToken(plaintext)
}

function usableToken(token: string): string | null {
  return token.length > 0 ? token : null
}

function decodeUtf8(raw: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    return null
  }
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}
