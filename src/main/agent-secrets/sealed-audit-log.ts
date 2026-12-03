/**
 * An append-only file of sealed records, one line each, shared by every record Orca keeps of agents
 * using a secret (saved-login sign-ins, API key calls). Each line is sealed on its own through the
 * same SecretStore as the vaults, so nothing in the file reads without this Mac's key. Lines are only
 * ever appended; when the next one would take the file past `maxBytes` it becomes `<file>.1`
 * (replacing an older one) and a new file starts.
 */
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { browserPasswordProtectionFailure } from '../browser-passwords/browser-password-vault-file'

export const SEALED_AUDIT_MAX_BYTES = 1024 * 1024
export const SEALED_AUDIT_READ_MAX = 500

export type SealedAuditSeal = {
  seal: (plain: string) => string | null
  unseal: (sealed: string) => string | null
}

export const secretStoreAuditSeal: SealedAuditSeal = {
  // Unprotected storage writes nothing: a plain-text record would outlive the vault's protection.
  seal: (plain) =>
    browserPasswordProtectionFailure()
      ? null
      : getSecretStore().encryptString(plain).toString('base64'),
  unseal: (sealed) => {
    try {
      return getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
    } catch {
      return null
    }
  }
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

async function linesOf(path: string): Promise<string[]> {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter((line) => line.length > 0)
  } catch {
    return []
  }
}

export type SealedAuditLogOptions<R> = {
  filePath: () => string
  /** A record from one unsealed line, or null when the line is not one. */
  parse: (json: string) => R | null
  /** Names the log in the warning a failed write leaves. */
  label: string
  sealer?: SealedAuditSeal
  maxBytes?: number
}

export class SealedAuditLog<R extends { entryId: string | null }> {
  // Appends run one at a time so a rotation never splits or interleaves lines.
  private queue: Promise<void> = Promise.resolve()
  private readonly sealer: SealedAuditSeal
  private readonly maxBytes: number

  constructor(private readonly options: SealedAuditLogOptions<R>) {
    this.sealer = options.sealer ?? secretStoreAuditSeal
    this.maxBytes = options.maxBytes ?? SEALED_AUDIT_MAX_BYTES
  }

  /** Resolves once the line is on disk or could not be written; never rejects. */
  append(record: R): Promise<void> {
    const next = this.queue.then(() => this.write(record))
    this.queue = next.catch((error: unknown) => {
      console.warn(`[${this.options.label}] Could not write the record:`, error)
    })
    return this.queue
  }

  private async write(record: R): Promise<void> {
    const sealed = this.sealer.seal(JSON.stringify(record))
    if (sealed === null) {
      throw new Error('secure storage is not available')
    }
    const line = `${sealed}\n`
    const path = this.options.filePath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const size = await sizeOf(path)
    if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) {
      await rename(path, `${path}.1`)
    }
    await appendFile(path, line, { encoding: 'utf8', mode: 0o600 })
  }

  /** Newest first; lines that do not unseal or parse are skipped. */
  async read(query: { entryId?: string; limit?: number } = {}): Promise<R[]> {
    await this.queue
    const path = this.options.filePath()
    const lines = [...(await linesOf(`${path}.1`)), ...(await linesOf(path))]
    const limit = Math.min(query.limit ?? SEALED_AUDIT_READ_MAX, SEALED_AUDIT_READ_MAX)
    const records: R[] = []
    for (let index = lines.length - 1; index >= 0 && records.length < limit; index -= 1) {
      const plain = this.sealer.unseal(lines[index])
      const record = plain === null ? null : this.options.parse(plain)
      if (record && (query.entryId === undefined || record.entryId === query.entryId)) {
        records.push(record)
      }
    }
    return records
  }
}
