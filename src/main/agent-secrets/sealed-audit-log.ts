/**
 * An append-only file of sealed records, one line each, shared by every record Orca keeps of agents
 * using a secret (saved-login sign-ins, API key calls). Each line is sealed on its own through the
 * same SecretStore as the vaults, so nothing in the file reads without this Mac's key. Lines are only
 * ever appended; when the next one would take the file past `maxBytes` it becomes `<file>.1`
 * (replacing an older one) and a new file starts.
 *
 * A use of a value (a fill, a request sent with a key, a key grant) is two lines with one `useId`:
 * its attempt (result `started`), on disk before the value is used, and its outcome after. A use
 * whose attempt cannot be written does not happen (`recordBeforeUse`). Reads show each use once:
 * its outcome, or the attempt alone when no outcome followed (Orca quit, or that write failed). A
 * call refused before any use is one line with no `useId`.
 */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, open, readFile, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getSecretStore, hasSecretStore } from '../../shared/secure-storage/secret-store'

export const SEALED_AUDIT_MAX_BYTES = 1024 * 1024
export const SEALED_AUDIT_READ_MAX = 500
/** The result of an attempt line: the use is about to happen, its outcome not yet known. */
export const SEALED_AUDIT_STARTED = 'started'
export const SEALED_AUDIT_USE_ID_MAX = 64

/** What every record in a sealed log has: the entry it is about, and the use it belongs to. */
export type SealedAuditLine = {
  entryId: string | null
  /** Ties a use's attempt line to its outcome line; absent on a call refused before any use. */
  useId?: string
  result: string
}

export function newSealedAuditUseId(): string {
  return randomUUID()
}

/** Writes one line: true once it is on disk, false when it could not be written. */
export type SealedAuditAppend<R> = (record: R) => Promise<boolean>

export type SealedAuditUse<T> = { recorded: true; value: T } | { recorded: false }

/**
 * The order every use of a saved password or API key takes: each attempt line is on disk before
 * `run` uses the value, and `run` never runs when one could not be written. The caller then writes
 * the outcome line(s) with the same `useId`. By then the use has happened and cannot be taken back,
 * so a failed outcome write only warns; the attempt line stays as the record of the use.
 */
export async function recordBeforeUse<R, T>(
  append: SealedAuditAppend<R>,
  attempts: readonly R[],
  run: () => Promise<T>
): Promise<SealedAuditUse<T>> {
  for (const attempt of attempts) {
    const written = await append(attempt).catch(() => false)
    if (!written) {
      return { recorded: false }
    }
  }
  return { recorded: true, value: await run() }
}

export type SealedAuditSeal = {
  seal: (plain: string) => string | null
  unseal: (sealed: string) => string | null
}

/**
 * The vaults' own protection check (`browserPasswordProtectionFailure`), as a yes or no. That one
 * builds a localized message through main's i18n, which reads Electron's locale; the runtime and the
 * CLI run this file on plain Node.
 */
function sealingIsProtected(): boolean {
  if (!hasSecretStore()) {
    return false
  }
  const store = getSecretStore()
  return store.isEncryptionAvailable() && store.describeProtectionGap() === null
}

export const secretStoreAuditSeal: SealedAuditSeal = {
  // Unprotected storage writes nothing: a plain-text record would outlive the vault's protection.
  seal: (plain) =>
    sealingIsProtected() ? getSecretStore().encryptString(plain).toString('base64') : null,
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

// A crash mid-append can leave a last line without its newline.
async function endsWithNewline(path: string, size: number): Promise<boolean> {
  const handle = await open(path, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, size - 1)
    return bytesRead === 1 && buffer[0] === 0x0a
  } finally {
    await handle.close()
  }
}

/**
 * Puts a folder's name changes (a file just created, a rotation's rename) on disk. Windows cannot
 * open a folder to flush it, so there the names are left to NTFS's own metadata journal.
 */
async function syncFolder(folder: string): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const handle = await open(folder, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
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

export type SealedAuditQuery<R> = {
  entryId?: string
  /** Keeps only the records it accepts; `limit` counts the kept ones. */
  filter?: (record: R) => boolean
  limit?: number
}

export class SealedAuditLog<R extends SealedAuditLine> {
  // Appends and reads run one at a time, so a rotation never splits or interleaves lines and never
  // moves records between the two files while a read is between them.
  private queue: Promise<void> = Promise.resolve()
  private readonly sealer: SealedAuditSeal
  private readonly maxBytes: number
  // The folder whose names are on disk, until this log creates or rotates a file in it again.
  private syncedFolder: string | null = null

  constructor(private readonly options: SealedAuditLogOptions<R>) {
    this.sealer = options.sealer ?? secretStoreAuditSeal
    this.maxBytes = options.maxBytes ?? SEALED_AUDIT_MAX_BYTES
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /**
   * True once the line is on disk (an attempt line flushed there); false, after a warning, when it
   * could not be written or flushed. Never rejects. A use checks it through `recordBeforeUse`
   * before the value goes anywhere.
   */
  append(record: R): Promise<boolean> {
    return this.enqueue(() => this.write(record)).then(
      () => true,
      (error: unknown) => {
        console.warn(`[${this.options.label}] Could not write the record:`, error)
        return false
      }
    )
  }

  private async write(record: R): Promise<void> {
    const sealed = this.sealer.seal(JSON.stringify(record))
    if (sealed === null) {
      throw new Error('secure storage is not available')
    }
    const line = `${sealed}\n`
    const path = this.options.filePath()
    const folder = dirname(path)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    // An attempt line lets a use go ahead, so it must outlive a crash right after the use: flushed
    // to the disk, with the file's name, before append says true. That costs a few ms (about 4 on a
    // Mac SSD), so outcome and refusal lines skip it: a crash that loses one leaves the attempt
    // reading `started`, as the record already allows for.
    const flush = record.result === SEALED_AUDIT_STARTED
    const size = await sizeOf(path)
    if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) {
      await rename(path, `${path}.1`)
      this.syncedFolder = null
      await appendFile(path, line, { encoding: 'utf8', mode: 0o600, flush })
    } else {
      if (size === 0) {
        this.syncedFolder = null
      }
      // Start after a torn last line, not on it: joined, both lines would fail to unseal.
      const fresh = size === 0 || (await endsWithNewline(path, size))
      await appendFile(path, fresh ? line : `\n${line}`, { encoding: 'utf8', mode: 0o600, flush })
    }
    if (flush && this.syncedFolder !== folder) {
      await syncFolder(folder)
      this.syncedFolder = folder
    }
  }

  /**
   * Newest first, one record per use: an attempt line whose outcome line is in the file is left
   * out. Lines that do not unseal or parse are skipped.
   */
  async read(query: SealedAuditQuery<R> = {}): Promise<R[]> {
    const lines = await this.enqueue(async () => {
      const path = this.options.filePath()
      return [...(await linesOf(`${path}.1`)), ...(await linesOf(path))]
    })
    const limit = Math.min(query.limit ?? SEALED_AUDIT_READ_MAX, SEALED_AUDIT_READ_MAX)
    const records: R[] = []
    // Reading newest first, a use's outcome comes before its attempt.
    const ended = new Set<string>()
    for (let index = lines.length - 1; index >= 0 && records.length < limit; index -= 1) {
      const plain = this.sealer.unseal(lines[index])
      const record = plain === null ? null : this.options.parse(plain)
      if (record?.useId !== undefined) {
        if (record.result !== SEALED_AUDIT_STARTED) {
          ended.add(record.useId)
        } else if (ended.has(record.useId)) {
          continue
        }
      }
      if (
        record &&
        (query.entryId === undefined || record.entryId === query.entryId) &&
        (query.filter === undefined || query.filter(record))
      ) {
        records.push(record)
      }
    }
    return records
  }
}
