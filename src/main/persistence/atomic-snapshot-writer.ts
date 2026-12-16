import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  renameFileWithWindowsRetry,
  renameFileWithWindowsRetryAsync
} from '../../shared/file-write/windows-retry-file-operations'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles
} from '../filesystem/durable-file-write'

const STALE_WRITE_TEMP_AGE_MS = 24 * 60 * 60 * 1000

export type AtomicSnapshotWriterOptions = {
  fileMode?: number
  /** Reapplied best-effort on POSIX; Windows permissions use ACLs. */
  directoryMode?: number
  skipUnchanged?: boolean
}

/** Coalesce async temp/rename writes; quit paths can synchronously supersede pending generations. */
export class AtomicSnapshotWriter {
  private writeGeneration = 0
  private lastCommittedGeneration = 0
  private lastCommittedContent: string | null = null
  private writeRequested = false
  private closed = false
  private pendingWrite: Promise<void> | null = null
  private pendingSerialize: (() => string) | null = null
  private pendingGeneration = 0
  private readonly staleTempCleanup: Promise<void>
  private inFlightAsyncTmpFile: string | null = null

  constructor(
    private readonly resolveFile: () => string,
    private readonly options: AtomicSnapshotWriterOptions = {}
  ) {
    this.staleTempCleanup = removeStaleDurableWriteTempFiles(resolveFile(), {
      minimumAgeMs: STALE_WRITE_TEMP_AGE_MS
    })
  }

  write(serialize: () => string): Promise<void> {
    if (this.closed) {
      return Promise.resolve()
    }
    this.writeRequested = true
    this.pendingSerialize = serialize
    this.pendingGeneration = ++this.writeGeneration
    // drainWrites awaits before clearing pendingWrite, so this assignment wins.
    this.pendingWrite ??= this.drainWrites()
    return this.pendingWrite
  }

  writeSync(serialize: () => string): void {
    const file = this.resolveFile()
    this.prepareDirectorySync(dirname(file))
    if (this.inFlightAsyncTmpFile) {
      try {
        unlinkSync(this.inFlightAsyncTmpFile)
        this.inFlightAsyncTmpFile = null
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          void this.write(serialize).catch((writeError) => {
            console.error('[atomic-snapshot-writer] Failed to write snapshot:', writeError)
          })
          throw error
        }
      }
    }
    const { tmpFile, json, generation } = this.preparePayload(
      file,
      serialize,
      ++this.writeGeneration
    )
    if (this.isUnchanged(json)) {
      // Fence older async renames even when the newest bytes are already on disk.
      this.lastCommittedGeneration = Math.max(this.lastCommittedGeneration, generation)
      return
    }
    writeFileSync(tmpFile, json, {
      encoding: 'utf-8',
      mode: this.options.fileMode
    })
    try {
      renameFileWithWindowsRetry(tmpFile, file)
    } catch (error) {
      try {
        unlinkSync(tmpFile)
      } catch {}
      throw error
    }
    this.lastCommittedGeneration = Math.max(this.lastCommittedGeneration, generation)
    this.lastCommittedContent = json
  }

  waitForPendingWrite(): Promise<void> {
    return this.pendingWrite ?? Promise.resolve()
  }

  primeCommittedContent(content: string | null): void {
    this.lastCommittedContent = content
  }

  /** Prevent async publication and drop queued work; synchronous quit writes remain allowed. */
  close(): void {
    this.closed = true
    this.writeRequested = false
    this.pendingSerialize = null
  }

  private isUnchanged(json: string): boolean {
    return this.options.skipUnchanged === true && json === this.lastCommittedContent
  }

  private preparePayload(
    finalPath: string,
    serialize: () => string,
    generation: number
  ): {
    tmpFile: string
    json: string
    generation: number
  } {
    return {
      tmpFile: durableWriteTempPath(finalPath),
      json: serialize(),
      generation
    }
  }

  private prepareDirectorySync(dir: string): void {
    mkdirSync(dir, { recursive: true, mode: this.options.directoryMode })
    if (this.options.directoryMode !== undefined && process.platform !== 'win32') {
      try {
        chmodSync(dir, this.options.directoryMode)
      } catch {}
    }
  }

  private async prepareDirectory(dir: string): Promise<void> {
    await mkdir(dir, {
      recursive: true,
      mode: this.options.directoryMode
    }).catch(() => {})
    if (this.options.directoryMode !== undefined && process.platform !== 'win32') {
      await chmod(dir, this.options.directoryMode).catch(() => {})
    }
  }

  private async drainWrites(): Promise<void> {
    try {
      await this.staleTempCleanup
      let firstError: unknown = null
      while (this.writeRequested && !this.closed) {
        this.writeRequested = false
        const serialize = this.pendingSerialize!
        const generation = this.pendingGeneration
        try {
          await this.writeToDiskAsync(serialize, generation)
        } catch (error) {
          firstError ??= error
          if (!this.writeRequested) {
            throw error
          }
        }
      }
      if (firstError) {
        throw firstError
      }
    } finally {
      // Clear synchronously with the empty-queue observation so later callers start a fresh drain.
      this.pendingWrite = null
    }
  }

  private async writeToDiskAsync(serialize: () => string, generation: number): Promise<void> {
    const file = this.resolveFile()
    await this.prepareDirectory(dirname(file))
    if (this.closed || this.lastCommittedGeneration >= generation) {
      return
    }
    const { tmpFile, json } = this.preparePayload(file, serialize, generation)
    if (this.isUnchanged(json)) {
      return
    }
    let renamed = false
    try {
      await writeFile(tmpFile, json, {
        encoding: 'utf-8',
        mode: this.options.fileMode
      })
      this.inFlightAsyncTmpFile = tmpFile
      try {
        // Rechecked before every Windows retry: a backoff can span a quit writeSync or close().
        renamed = await renameFileWithWindowsRetryAsync(
          tmpFile,
          file,
          () => !this.closed && this.lastCommittedGeneration < generation
        )
        if (renamed) {
          this.lastCommittedGeneration = Math.max(this.lastCommittedGeneration, generation)
          this.lastCommittedContent = json
        }
      } catch (err) {
        if (
          (err as NodeJS.ErrnoException).code !== 'ENOENT' ||
          this.lastCommittedGeneration < generation
        ) {
          throw err
        }
      } finally {
        if (this.inFlightAsyncTmpFile === tmpFile) {
          this.inFlightAsyncTmpFile = null
        }
      }
    } finally {
      if (!renamed) {
        await rm(tmpFile, { force: true }).catch(() => {})
      }
    }
  }
}
