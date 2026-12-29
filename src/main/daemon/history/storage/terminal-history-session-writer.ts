import { promises as fsPromises } from 'node:fs'
import { join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  renameFileWithWindowsRetryAsync,
  retryWindowsFileOperationAsync
} from '../../../../shared/file-write/windows-retry-file-operations'
import {
  decodeLogHeader,
  encodeLogBatch,
  encodeLogHeader,
  LOG_HEADER_BYTES
} from './terminal-history-log'
import {
  readTerminalHistoryMetaFromDirAsync,
  updateTerminalHistoryProbedCwd,
  replaceTerminalHistoryMetaAsync,
  type SessionMeta
} from './terminal-history-metadata'
import { clearTerminalHistoryRecoveryProtectionAsync } from './terminal-history-recovery-quarantine'
import {
  copyDamagedTerminalHistoryAside,
  type DamagedTerminalHistory
} from './terminal-history-damaged-files'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { readTerminalHistoryJsonAsync } from './terminal-history-file-reader'
import { TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES } from './terminal-history-file-limits'
import { serializeTerminalCheckpointWithinLimit } from '../restoration/terminal-checkpoint-serializer'
import {
  PRIVATE_FILE_MODE,
  tightenPathModeAsync
} from '../../endpoint/publication/daemon-private-file-modes'
import type {
  HistoryAppendResult,
  HistoryCheckpointOptions
} from './terminal-history-manager-options'
import { tightenTerminalHistorySessionDirMode } from './terminal-history-session-files'

// Bound replay work and disk use; a full log requests a checkpoint before accepting more output.
const LOG_MAX_BYTES = 5 * 1024 * 1024
// Leaves room for later batches, so compaction can fold the log while it still holds every drained record.
const LOG_CHECKPOINT_DUE_BYTES = LOG_MAX_BYTES / 2
const KEPT_OUTPUT_MAX_BYTES = 2 * 1024 * 1024

const EMPTY_OUTPUT: PendingOutputRecord = { kind: 'output', data: '' }

export type KeptOutputBatch = { seq: number; records: PendingOutputRecord[] }

export class TerminalHistorySessionWriter {
  readonly checkpointPath: string
  readonly logPath: string
  private logGeneration: number | null
  private logBytes: number | null
  private logStateLoad: Promise<void> | null = null
  private lastRecordedCwd: string | null = null
  /** Batches the disk refused; the daemon no longer has them. */
  private kept: KeptOutputBatch[] = []
  private keptBytes = 0
  private lastWriteFailed = false
  private logTorn = false

  constructor(
    readonly dir: string,
    fresh: boolean,
    private readonly checkpointMaxBytes = TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES,
    private damaged: DamagedTerminalHistory | null = null
  ) {
    this.checkpointPath = join(dir, 'checkpoint.json')
    this.logPath = join(dir, 'output.log')
    this.logGeneration = fresh ? 0 : null
    this.logBytes = fresh ? 0 : null
    // Warm attach must tighten files created with older, umask-derived permissions.
    tightenTerminalHistorySessionDirMode(dir)
  }

  /** The old files are still the tab's history, so an exit must not mark them ended. */
  get keepsDamagedFiles(): boolean {
    return this.damaged !== null
  }

  get hasFailedWrite(): boolean {
    return this.lastWriteFailed
  }

  async appendIncrements(
    seq: number,
    records: PendingOutputRecord[]
  ): Promise<HistoryAppendResult> {
    if (this.damaged) {
      return 'needs-checkpoint'
    }
    const added = records.length > 0 ? [{ seq, records }] : []
    try {
      await this.resolveLogState()
      const batch = Buffer.concat(
        [...this.kept, ...added].map((entry) => encodeLogBatch(entry.seq, entry.records))
      )
      const projectedBytes = Math.max(this.logBytes ?? 0, LOG_HEADER_BYTES) + batch.length
      if (
        projectedBytes > LOG_MAX_BYTES ||
        !(await this.retryFirstFailure(() => this.appendToLog(batch)))
      ) {
        return 'needs-checkpoint'
      }
    } catch (error) {
      if (!this.keepForNextSave(error, added[0])) {
        throw error
      }
      return 'not-written'
    }
    this.dropKept()
    return (this.logBytes ?? 0) > LOG_CHECKPOINT_DUE_BYTES ? 'checkpoint-due' : 'ok'
  }

  /** A tab that already failed is tried at every save; quick retries on top would hold up a quit. */
  private retryFirstFailure<T>(operation: () => Promise<T>): Promise<T> {
    return this.lastWriteFailed ? operation() : retryWindowsFileOperationAsync(operation)
  }

  /** False when the log is no longer the one this writer wrote. */
  private async appendToLog(batch: Buffer): Promise<boolean> {
    if (this.logBytes === 0) {
      await fsPromises.writeFile(this.logPath, encodeLogHeader(this.logGeneration ?? 0), {
        mode: PRIVATE_FILE_MODE
      })
      this.logBytes = LOG_HEADER_BYTES
    } else if (this.logTorn && !(await this.cutTornLog())) {
      return false
    }
    this.logTorn = true
    await fsPromises.appendFile(this.logPath, batch, { mode: PRIVATE_FILE_MODE })
    this.logTorn = false
    this.logBytes = (this.logBytes ?? LOG_HEADER_BYTES) + batch.length
    return true
  }

  private async cutTornLog(): Promise<boolean> {
    const length = this.logBytes ?? 0
    const handle = await fsPromises.open(this.logPath, 'r+')
    try {
      const header = Buffer.alloc(LOG_HEADER_BYTES)
      await handle.read(header, 0, LOG_HEADER_BYTES, 0)
      if ((await handle.stat()).size < length || decodeLogHeader(header) !== this.logGeneration) {
        return false
      }
      await handle.truncate(length)
    } finally {
      await handle.close()
    }
    this.logTorn = false
    return true
  }

  /** What a save must add to the files; null when only the live screen can replace them. */
  async outputMissingFromFiles(): Promise<KeptOutputBatch[] | null> {
    if (this.logTorn && !(await this.retryFirstFailure(() => this.cutTornLog()))) {
      return null
    }
    return this.kept
  }

  /** False above the limit; the caller then stops saving the tab. */
  keepForNextSave(error: unknown, batch?: KeptOutputBatch): boolean {
    if (batch && this.keptBytes >= KEPT_OUTPUT_MAX_BYTES) {
      this.dropKept()
      return false
    }
    if (batch) {
      // Every take has a number, and a missing one makes the whole log unreadable.
      const records = batch.records.length > 0 ? batch.records : [EMPTY_OUTPUT]
      this.kept.push({ seq: batch.seq, records })
      this.keptBytes += encodeLogBatch(batch.seq, records).length
    }
    if (!this.lastWriteFailed) {
      console.warn('[history] save failed; trying again at the next one:', this.dir, error)
    }
    this.lastWriteFailed = true
    return true
  }

  private dropKept(): void {
    this.kept = []
    this.keptBytes = 0
    this.lastWriteFailed = false
  }

  async checkpoint(
    snapshot: TerminalSnapshot,
    opts?: HistoryCheckpointOptions
  ): Promise<{ result: 'committed' | 'not-written' } | { result: 'retryable'; error: Error }> {
    let published = false
    try {
      return await this.writeCheckpoint(snapshot, opts, () => {
        published = true
      })
    } catch (error) {
      const batch =
        !published && opts?.pendingOutputSeq !== undefined && opts.drainedRecords
          ? { seq: opts.pendingOutputSeq, records: opts.drainedRecords }
          : undefined
      if (!this.keepForNextSave(error, batch)) {
        throw error
      }
      return { result: 'not-written' }
    }
  }

  private async writeCheckpoint(
    snapshot: TerminalSnapshot,
    opts: HistoryCheckpointOptions | undefined,
    onPublished: () => void
  ): Promise<{ result: 'committed' } | { result: 'retryable'; error: Error }> {
    // Damaged metadata can be any size, and this save replaces it.
    const meta = this.damaged?.meta ?? (await readTerminalHistoryMetaFromDirAsync(this.dir))
    // Keep the last known cwd until the shell sends OSC 7.
    const effectiveCwd = snapshot.cwd ?? (await this.lastKnownCwd(meta))
    await this.resolveLogState()
    const generation = (this.logGeneration ?? 0) + 1
    let data: string
    try {
      data = await serializeTerminalCheckpointWithinLimit(
        snapshot,
        {
          cwd: effectiveCwd,
          generation,
          ...(opts?.pendingOutputSeq !== undefined
            ? { pendingOutputSeq: opts.pendingOutputSeq }
            : {}),
          checkpointedAt: new Date().toISOString()
        },
        this.checkpointMaxBytes
      )
    } catch (error) {
      return {
        result: 'retryable',
        error: error instanceof Error ? error : new Error(String(error))
      }
    }
    await this.publishCheckpoint(data)
    onPublished()
    this.dropKept()
    this.logTorn = false
    this.logGeneration = generation
    this.logBytes = 0
    try {
      await fsPromises.writeFile(this.logPath, encodeLogHeader(generation), {
        mode: PRIVATE_FILE_MODE
      })
      this.logBytes = LOG_HEADER_BYTES
    } catch {
      // The old log no longer counts beside this checkpoint; the next append writes the header.
    }
    this.lastRecordedCwd = effectiveCwd
    if (meta?.lastProbedCwd !== undefined || meta?.movedFolders !== undefined) {
      await updateTerminalHistoryProbedCwd(this.dir, null)
    }
    if (this.damaged) {
      await replaceTerminalHistoryMetaAsync(this.dir, this.damaged.meta)
      await fsPromises.rm(join(this.dir, 'scrollback.bin'), { force: true })
      this.damaged = null
    }
    await clearTerminalHistoryRecoveryProtectionAsync(this.dir)
    return { result: 'committed' }
  }

  /** The rename is the one step that replaces the old text; anything failing before it changes nothing. */
  private async publishCheckpoint(data: string): Promise<void> {
    const tmpPath = `${this.checkpointPath}.tmp`
    let copiesDir: string | null = null
    try {
      // Create temporary files privately before publishing the checkpoint.
      await fsPromises.writeFile(tmpPath, data, { mode: PRIVATE_FILE_MODE })
      // Creation mode does not tighten a temporary file left by an earlier crash.
      await tightenPathModeAsync(tmpPath, PRIVATE_FILE_MODE)
      if (this.damaged) {
        copiesDir = await copyDamagedTerminalHistoryAside(this.damaged, this.dir)
      }
      // A transient AV lock here would otherwise disable the session's history until it exits.
      await renameFileWithWindowsRetryAsync(tmpPath, this.checkpointPath)
    } catch (error) {
      if (this.damaged) {
        // A partial file or unneeded copies would keep a full disk full.
        await fsPromises.rm(tmpPath, { force: true }).catch(() => {})
        if (copiesDir) {
          await fsPromises.rm(copiesDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      throw error
    }
  }

  async recordProbedCwd(cwd: string): Promise<void> {
    if (this.damaged) {
      return
    }
    if (this.lastRecordedCwd === null) {
      const meta = await readTerminalHistoryMetaFromDirAsync(this.dir)
      if (this.lastRecordedCwd === null) {
        this.lastRecordedCwd = await this.lastKnownCwd(meta)
      }
    }
    if (cwd === this.lastRecordedCwd) {
      return
    }
    await updateTerminalHistoryProbedCwd(this.dir, cwd)
    this.lastRecordedCwd = cwd
  }

  private async lastKnownCwd(meta: SessionMeta | null): Promise<string | null> {
    return (
      meta?.lastProbedCwd ??
      this.lastRecordedCwd ??
      (await this.readCheckpointFields()).cwd ??
      meta?.cwd ??
      null
    )
  }

  // Warm writers must extend the existing generation without clobbering its log.
  private resolveLogState(): Promise<void> {
    if (this.logBytes !== null && this.logGeneration !== null) {
      return Promise.resolve()
    }
    if (this.logStateLoad) {
      return this.logStateLoad
    }
    const load = this.loadLogStateAsync().finally(() => {
      if (this.logStateLoad === load) {
        this.logStateLoad = null
      }
    })
    this.logStateLoad = load
    return load
  }

  private async loadLogStateAsync(): Promise<void> {
    let headerGeneration: number | null = null
    let size = 0
    try {
      const handle = await fsPromises.open(this.logPath, 'r')
      try {
        size = (await handle.stat()).size
        const header = Buffer.alloc(LOG_HEADER_BYTES)
        const { bytesRead } = await handle.read(header, 0, LOG_HEADER_BYTES, 0)
        if (bytesRead === LOG_HEADER_BYTES) {
          headerGeneration = decodeLogHeader(header)
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      // Starting over on a log that is only locked would erase it.
      if (!isFileMissing(error)) {
        throw error
      }
    }
    if (headerGeneration !== null) {
      this.logGeneration = headerGeneration
      this.logBytes = size
      return
    }
    this.logBytes = 0
    this.logGeneration = (await this.readCheckpointFields()).generation ?? 0
  }

  private async readCheckpointFields(): Promise<{ generation?: number; cwd?: string }> {
    try {
      const { generation, cwd } = await readTerminalHistoryJsonAsync<
        Partial<Record<'generation' | 'cwd', unknown>>
      >(this.checkpointPath, TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES)
      return {
        ...(typeof generation === 'number' ? { generation } : {}),
        ...(typeof cwd === 'string' ? { cwd } : {})
      }
    } catch {
      return {}
    }
  }
}
