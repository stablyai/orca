import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import type { IntegrationCredentialService } from '#shared/secure-storage/integration-credential-errors'
import {
  credentialFileIsAbsent,
  inCredentialFileOrder,
  stageCredentialFile
} from './credential-file-io'
import { isElectronSyncEncryptionAvailable } from './electron-sync-secret-sealing'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from './integration-credential-file'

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
   */
  async readOrSetAside(): Promise<Record<string, T>> {
    try {
      return await this.read()
    } catch (error) {
      if (!(error instanceof CredentialDecryptionError) || !isElectronSyncEncryptionAvailable()) {
        throw error
      }
      const raw = await readFile(this.path)
      // Named by content, so tries that fail later don't pile up copies.
      const digest = createHash('sha256').update(raw).digest('hex').slice(0, 16)
      await stageCredentialFile(`${this.path}.corrupt-${digest}`, raw, { durable: true })
      return {}
    }
  }

  async write(records: Record<string, T>): Promise<void> {
    await this.writeIf(records)
  }

  /** False when `shouldPublish`, asked last before the file is replaced, kept it as it was. */
  async writeIf(records: Record<string, T>, shouldPublish?: () => boolean): Promise<boolean> {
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
      shouldPublish
    )
    await restrictCredentialFileToOwner(this.path)
    return isPublished
  }
}
