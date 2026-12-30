import { promises as fsPromises } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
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
  clearTerminalHistoryEnd,
  newTerminalHistoryMeta,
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
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  tightenPathModeAsync
} from '../../endpoint/publication/daemon-private-file-modes'
import type {
  HistoryAppendResult,
  HistoryCheckpointOptions
} from './terminal-history-manager-options'
import { tightenTerminalHistorySessionDirMode } from './terminal-history-session-files'
import { setUnreadableTerminalHistoryAside } from './terminal-history-unreadable-files'

// Bound replay work and disk use; a full log requests a checkpoint before accepting more output.
const LOG_MAX_BYTES = 5 * 1024 * 1024
// Leaves room for later batches, so compaction can fold the log while it still holds every drained record.
const LOG_CHECKPOINT_DUE_BYTES = LOG_MAX_BYTES / 2

/** Output that left the daemon but is not in the files. */
export type KeptOutput = {
  seq: number
  records: PendingOutputRecord[]
  /** False when output before it may be missing too; the log must have no gap. */
  followsLog: boolean
}

async function isMissing(path: string): Promise<boolean> {
  return isFileMissing(await fsPromises.access(path).catch((error: unknown) => error))
}

export class TerminalHistorySessionWriter {
  readonly checkpointPath: string
  readonly logPath: string
  private logGeneration: number | null
  private logBytes: number | null
  private logStateLoad: Promise<void> | null = null
  private lastRecordedCwd: string | null = null
  private cwdUnsaved = false
  /** The files still call the terminal ended; until a save corrects that, a crash loses its text. */
  endUncleared = false
  private kept: KeptOutput | null = null
  private outputUnsaved = false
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

  get hasUnsavedOutput(): boolean {
    return this.outputUnsaved
  }

  get keptOutput(): KeptOutput | null {
    return this.kept
  }

  keepOutput(kept: KeptOutput | null, error?: unknown): void {
    this.kept = kept
    if (error && !this.outputUnsaved) {
      console.warn('[history] save failed; a later one tries again:', this.dir, error)
    }
    this.outputUnsaved = true
  }

  confirmSaved(): void {
    this.outputUnsaved = this.kept !== null
  }

  async clearEnd(): Promise<void> {
    if (this.endUncleared) {
      await clearTerminalHistoryEnd(this.dir).then(
        () => (this.endUncleared = false),
        () => {} // The next save tries again.
      )
    }
  }

  async appendIncrements(
    seq: number,
    records: PendingOutputRecord[]
  ): Promise<HistoryAppendResult> {
    if (this.damaged) {
      return 'needs-checkpoint'
    }
    const added = { seq, records, followsLog: true }
    try {
      const result = await this.appendToLog(added)
      if (result === 'needs-checkpoint') {
        this.keepOutput(added)
      } else {
        this.confirmSaved()
      }
      return result
    } catch (error) {
      this.keepOutput(added, error)
      return 'not-written'
    }
  }

  /** The output still counts as unsaved until a later take shows that none was lost meanwhile. */
  async appendKept(): Promise<HistoryAppendResult> {
    if (!this.kept) {
      return 'ok'
    }
    if (!this.kept.followsLog) {
      return 'needs-checkpoint'
    }
    try {
      const result = await this.appendToLog(this.kept)
      if (result !== 'needs-checkpoint') {
        this.kept = null
      }
      return result
    } catch {
      return 'not-written'
    }
  }

  private async appendToLog({
    seq,
    records
  }: KeptOutput): Promise<'ok' | 'checkpoint-due' | 'needs-checkpoint'> {
    await this.clearEnd()
    await this.resolveLogState()
    const batch = encodeLogBatch(seq, records)
    const projectedBytes = Math.max(this.logBytes ?? 0, LOG_HEADER_BYTES) + batch.length
    if (projectedBytes > LOG_MAX_BYTES) {
      return 'needs-checkpoint'
    }
    const write = (): Promise<boolean> => this.writeBatch(batch)
    // A tab that already failed is tried at every save; quick retries on top would hold up others.
    if (!(await (this.outputUnsaved ? write() : retryWindowsFileOperationAsync(write)))) {
      return 'needs-checkpoint'
    }
    return (this.logBytes ?? 0) > LOG_CHECKPOINT_DUE_BYTES ? 'checkpoint-due' : 'ok'
  }

  /** False when the log is no longer the one this writer wrote. */
  private async writeBatch(batch: Buffer): Promise<boolean> {
    if (this.logBytes === 0) {
      await fsPromises.writeFile(this.logPath, encodeLogHeader(this.logGeneration ?? 0), {
        mode: PRIVATE_FILE_MODE
      })
      this.logBytes = LOG_HEADER_BYTES
    } else if (this.logTorn && !(await this.cutTornLog(this.logBytes ?? 0))) {
      return false
    }
    this.logTorn = true
    await fsPromises.appendFile(this.logPath, batch, { mode: PRIVATE_FILE_MODE })
    this.logTorn = false
    this.logBytes = (this.logBytes ?? LOG_HEADER_BYTES) + batch.length
    return true
  }

  private async cutTornLog(length: number): Promise<boolean> {
    let handle: FileHandle
    try {
      handle = await fsPromises.open(this.logPath, 'r+')
    } catch (error) {
      if (isFileMissing(error)) {
        return false
      }
      throw error
    }
    try {
      const header = Buffer.alloc(LOG_HEADER_BYTES)
      await handle.read(header, 0, LOG_HEADER_BYTES, 0)
      if ((await handle.stat()).size < length || decodeLogHeader(header) !== this.logGeneration) {
        return false
      }
      await handle.truncate(length)
      return true
    } finally {
      await handle.close()
    }
  }

  async checkpoint(
    snapshot: TerminalSnapshot,
    opts?: HistoryCheckpointOptions
  ): Promise<{ result: 'committed' | 'not-written' } | { result: 'retryable'; error: Error }> {
    try {
      return await this.writeCheckpoint(snapshot, opts)
    } catch (error) {
      this.keepOutput(this.kept, error)
      return { result: 'not-written' }
    }
  }

  private async writeCheckpoint(
    snapshot: TerminalSnapshot,
    opts?: HistoryCheckpointOptions
  ): Promise<{ result: 'committed' } | { result: 'retryable'; error: Error }> {
    if (opts?.startsOver) {
      await this.recreateFolder()
    }
    // Damaged metadata can be any size, and this save replaces it.
    let metaLocked = false
    const meta =
      this.damaged?.meta ??
      (await readTerminalHistoryMetaFromDirAsync(this.dir).catch(() => {
        metaLocked = true
        return null
      }))
    // Keep the last known cwd until the shell sends OSC 7.
    const effectiveCwd =
      snapshot.cwd ??
      (this.cwdUnsaved ? this.lastRecordedCwd : null) ??
      (await this.lastKnownCwd(meta))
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
    const { cols, rows } = snapshot
    await this.publishCheckpoint(data, {
      tryOnce: this.outputUnsaved || opts?.tryOnce === true,
      startsOver: opts?.startsOver === true,
      // Nothing restores a checkpoint without metadata.
      newMeta:
        !meta && (opts?.startsOver || (await isMissing(join(this.dir, 'meta.json'))))
          ? newTerminalHistoryMeta({ cwd: effectiveCwd ?? '', cols, rows }, null)
          : null
    })
    this.logTorn = false
    this.logGeneration = generation
    this.logBytes = 0
    try {
      await fsPromises.writeFile(this.logPath, encodeLogHeader(generation), {
        mode: PRIVATE_FILE_MODE
      })
      this.logBytes = LOG_HEADER_BYTES
    } catch {
      // The old log no longer counts beside this checkpoint; the next append starts a new one.
      await fsPromises.rm(this.logPath, { force: true }).catch(() => {})
    }
    this.lastRecordedCwd = effectiveCwd
    // An older probed folder left in the metadata outranks this checkpoint.
    const wasCwdUnsaved = this.cwdUnsaved
    this.cwdUnsaved &&= metaLocked
    await this.clearEnd()
    if (meta?.lastProbedCwd !== undefined || meta?.movedFolders !== undefined) {
      // All output is saved by now; the next full save clears it again.
      await updateTerminalHistoryProbedCwd(this.dir, null).catch(() => {
        this.cwdUnsaved = wasCwdUnsaved
      })
    }
    if (this.damaged) {
      await replaceTerminalHistoryMetaAsync(this.dir, this.damaged.meta)
      await fsPromises.rm(join(this.dir, 'scrollback.bin'), { force: true })
      this.damaged = null
    }
    await clearTerminalHistoryRecoveryProtectionAsync(this.dir)
    this.kept = null
    this.outputUnsaved = false
    return { result: 'committed' }
  }

  /** Fails while the folder of all terminals is away too: that one can come back with every row. */
  private async recreateFolder(): Promise<void> {
    if (await isMissing(this.dir)) {
      await fsPromises.mkdir(this.dir, { mode: PRIVATE_DIR_MODE })
    }
  }

  /** The rename is the one step that replaces the old text; anything failing before it changes nothing. */
  private async publishCheckpoint(
    data: string,
    opts: { tryOnce: boolean; startsOver: boolean; newMeta: SessionMeta | null }
  ): Promise<void> {
    const tmpPath = `${this.checkpointPath}.tmp`
    let copiesDir: string | null = null
    let putBack: (() => Promise<void>) | null = null
    try {
      // Create temporary files privately before publishing the checkpoint.
      await fsPromises.writeFile(tmpPath, data, { mode: PRIVATE_FILE_MODE })
      // Creation mode does not tighten a temporary file left by an earlier crash.
      await tightenPathModeAsync(tmpPath, PRIVATE_FILE_MODE)
      if (this.damaged) {
        copiesDir = await copyDamagedTerminalHistoryAside(this.damaged, this.dir)
      }
      if (opts.startsOver) {
        putBack = await setUnreadableTerminalHistoryAside(this.dir, [
          'checkpoint.json',
          'output.log',
          // Last: the next start deletes a checkpoint that has no metadata.
          ...(opts.newMeta ? ['meta.json'] : [])
        ])
      }
      if (opts.newMeta) {
        await replaceTerminalHistoryMetaAsync(this.dir, opts.newMeta)
      }
      // A transient AV lock here would otherwise disable the session's history until it exits.
      await renameFileWithWindowsRetryAsync(tmpPath, this.checkpointPath, undefined, {
        attempts: opts.tryOnce ? 1 : undefined
      })
    } catch (error) {
      await putBack?.()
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
    await this.clearEnd()
    if (this.lastRecordedCwd === null) {
      // Locked says nothing about the saved folder, so the update below still runs.
      const meta = await readTerminalHistoryMetaFromDirAsync(this.dir).catch(() => undefined)
      if (meta !== undefined && this.lastRecordedCwd === null) {
        this.lastRecordedCwd = await this.lastKnownCwd(meta)
      }
    }
    if (cwd === this.lastRecordedCwd && !this.cwdUnsaved) {
      return
    }
    this.lastRecordedCwd = cwd
    this.cwdUnsaved = true
    await updateTerminalHistoryProbedCwd(this.dir, cwd)
    // A terminal still marked as ended takes no folder.
    this.cwdUnsaved = this.endUncleared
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
