import { createHash, randomUUID } from 'node:crypto'
import { chmod, link, mkdir, readFile, truncate, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  renameFileWithWindowsRetryAsync,
  retryWindowsFileOperationAsync
} from '#shared/file-write/windows-retry-file-operations'
import type { IntegrationCredentialService } from '#shared/secure-storage/integration-credential-errors'
import {
  credentialFileIsAbsent,
  inCredentialFileOrder,
  stageCredentialFile
} from './credential-file-io'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret
} from './electron-sync-secret-sealing'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from './integration-credential-file'
import { hasSealHeader } from './seal-header'

/**
 * Login records by key in one encrypted, owner-only file: `{ version: 1, [listKey]: records }`.
 * There is no file while there are no records.
 */
export class CredentialRecordFile<T> {
  private readonly fileSchema: z.ZodType<Record<string, unknown>>
  private readonly recordsSchema: z.ZodType<Record<string, T>>

  constructor(
    readonly path: string,
    private readonly service: IntegrationCredentialService,
    private readonly listKey: string,
    recordSchema: z.ZodType<T>
  ) {
    this.fileSchema = z.looseObject({ version: z.literal(1) })
    this.recordsSchema = z.record(z.string().min(1), recordSchema)
  }

  /** Runs a read or a read-change-write; none of this file starts before the last one ended. */
  serialized<R>(operation: () => Promise<R>): Promise<R> {
    return inCredentialFileOrder(`${this.path}.mutation`, operation)
  }

  async read(): Promise<Record<string, T>> {
    if (await credentialFileIsAbsent(this.path)) {
      return {}
    }
    const raw = await readFile(this.path)
    const token = await readStoredCredentialToken(this.service, raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError(this.service)
    }
    const file = this.fileSchema.safeParse(parsedJson)
    const records = this.recordsSchema.safeParse(file.data?.[this.listKey])
    if (!records.success) {
      throw new CredentialDecryptionError(this.service)
    }
    return records.data
  }

  /**
   * `read` for a write that may replace the file: one that doesn't open here is copied beside it
   * first and answers no records. Throws, so nothing is replaced, while nothing can be sealed.
   * Write what comes of it with `sealed`: the key store can lock in between.
   */
  async readOrSetAside(): Promise<{ records: Record<string, T>; setAside?: Buffer }> {
    try {
      return { records: await this.read() }
    } catch (error) {
      if (!(error instanceof CredentialDecryptionError) || !isElectronSyncEncryptionAvailable()) {
        throw error
      }
      const raw = await readFile(this.path)
      if (!(await this.keepSealedCopy(raw))) {
        throw error
      }
      return { records: {}, setAside: raw }
    }
  }

  /** False when the copy is not private. */
  private async keepSealedCopy(raw: Buffer): Promise<boolean> {
    // Named by content, so tries that fail later don't pile up copies.
    const digest = createHash('sha256').update(raw).digest('hex').slice(0, 16)
    // Base64 keeps damaged bytes as they are.
    const copy = hasSealHeader(raw) ? raw : await sealElectronSyncSecret(raw.toString('base64'))
    return stageCredentialFile(`${this.path}.corrupt-${digest}`, copy, {
      durable: true,
      requirePrivateWindowsFile: true
    })
  }

  /** Deletes the file that was set aside, unless another Orca has written a new one since. */
  async removeSetAside(setAside: Buffer): Promise<void> {
    if ((await credentialFileIsAbsent(this.path)) || !setAside.equals(await readFile(this.path))) {
      return
    }
    // Moved, not deleted: a new one can still land after the check above.
    const taken = `${this.path}.corrupt-${randomUUID()}.tmp`
    try {
      await renameFileWithWindowsRetryAsync(this.path, taken)
    } catch (error) {
      if (isFileMissing(error)) {
        return
      }
      throw error
    }
    const found = await readFile(taken)
    let isPutBack = false
    if (!setAside.equals(found)) {
      try {
        // Unlike a rename, never replaces an even newer one.
        await link(taken, this.path)
        isPutBack = true
      } catch (error) {
        if (!(await this.keepSealedCopy(found))) {
          throw error
        }
      }
    }
    try {
      await retryWindowsFileOperationAsync(() => unlink(taken))
    } catch (error) {
      // Once put back, `taken` is the same file as the one in use.
      if (!isPutBack) {
        await truncate(taken, 0).catch(() => {})
      }
      throw error
    }
  }

  /** `sealed`: throws rather than store the logins unsealed. */
  async write(records: Record<string, T>, { sealed = false } = {}): Promise<void> {
    await this.writeIf(records, undefined, sealed)
  }

  /** False when `shouldPublish`, asked last before the file is replaced, kept it as it was. */
  async writeIf(
    records: Record<string, T>,
    shouldPublish?: () => boolean,
    requireSealed = false
  ): Promise<boolean> {
    if (Object.keys(records).length === 0) {
      try {
        await unlink(this.path)
      } catch (error) {
        if (!isFileMissing(error)) {
          throw error
        }
      }
      return true
    }
    const dir = dirname(this.path)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      await chmod(dir, 0o700)
    } catch {}
    const payload = JSON.stringify({ version: 1, [this.listKey]: records })
    const isPublished = await writeEncryptedCredential(
      this.service,
      this.path,
      payload,
      shouldPublish,
      requireSealed
    )
    await restrictCredentialFileToOwner(this.path)
    return isPublished
  }
}
