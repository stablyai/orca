import { promises as fsPromises } from 'node:fs'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import {
  decodeLogHeader,
  encodeLogBatch,
  encodeLogHeader,
  LOG_HEADER_BYTES
} from './terminal-history-log'
import {
  newTerminalHistoryMeta,
  writeTerminalHistoryMeta,
  updateTerminalHistoryMeta,
  readTerminalHistoryMetaFromDirAsync,
  updateTerminalHistoryProbedCwd
} from './terminal-history-metadata'
import { clearTerminalHistoryRecoveryProtectionAsync } from './terminal-history-recovery-quarantine'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES } from './terminal-history-file-limits'
import { serializeTerminalCheckpointWithinLimit } from '../restoration/terminal-checkpoint-serializer'
import {
  PRIVATE_FILE_MODE,
  tightenPathModeAsync
} from '../../endpoint/publication/daemon-private-file-modes'
import type { OpenSessionOptions } from './terminal-history-manager-options'
import {
  clearReplayableTerminalHistorySessionFiles,
  tightenTerminalHistorySessionDirMode
} from './terminal-history-session-files'

// Bound replay work and disk use; a full log requests a checkpoint before accepting more output.
const LOG_MAX_BYTES = 5 * 1024 * 1024

export class TerminalHistorySessionWriter {
  readonly checkpointPath: string
  readonly logPath: string
  private logGeneration: number | null
  private logBytes: number | null
  private logStateLoad: Promise<void> | null = null
  private lastRecordedCwd: string | null = null

  constructor(
    readonly dir: string,
    fresh: boolean,
    private readonly checkpointMaxBytes = TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES,
    readonly ready: Promise<void> = Promise.resolve()
  ) {
    this.checkpointPath = join(dir, 'checkpoint.json')
    this.logPath = join(dir, 'output.log')
    this.logGeneration = fresh ? 0 : null
    this.logBytes = fresh ? 0 : null
    // Warm attach must tighten files created with older, umask-derived permissions.
    tightenTerminalHistorySessionDirMode(dir)
  }

  static open(
    dir: string,
    opts: OpenSessionOptions,
    resizeModel: string | null,
    checkpointMaxBytes: number
  ): TerminalHistorySessionWriter {
    const ready = writeTerminalHistoryMeta(dir, newTerminalHistoryMeta(opts, resizeModel)).then(
      async () => {
        if (!opts.quarantineUnreadableRecovery) {
          await clearReplayableTerminalHistorySessionFiles(dir)
        }
      }
    )
    return new TerminalHistorySessionWriter(dir, true, checkpointMaxBytes, ready)
  }

  async end(exitCode: number | null): Promise<void> {
    await this.ready
    await updateTerminalHistoryMeta(this.dir, { endedAt: new Date().toISOString(), exitCode })
  }

  async appendIncrements(
    seq: number,
    records: PendingOutputRecord[]
  ): Promise<'ok' | 'needs-checkpoint'> {
    await this.ready
    await this.resolveLogState()
    const batch = encodeLogBatch(seq, records)
    const projectedBytes = Math.max(this.logBytes ?? 0, LOG_HEADER_BYTES) + batch.length
    if (projectedBytes > LOG_MAX_BYTES) {
      return 'needs-checkpoint'
    }
    if (this.logBytes === 0) {
      await fsPromises.writeFile(this.logPath, encodeLogHeader(this.logGeneration ?? 0), {
        mode: PRIVATE_FILE_MODE
      })
      this.logBytes = LOG_HEADER_BYTES
    }
    await fsPromises.appendFile(this.logPath, batch, { mode: PRIVATE_FILE_MODE })
    this.logBytes = (this.logBytes ?? LOG_HEADER_BYTES) + batch.length
    return 'ok'
  }

  async checkpoint(
    snapshot: TerminalSnapshot,
    opts?: { pendingOutputSeq?: number }
  ): Promise<{ result: 'committed' } | { result: 'retryable'; error: Error }> {
    await this.ready
    const meta = await readTerminalHistoryMetaFromDirAsync(this.dir)
    // Preserve probed or metadata cwd until the shell sends OSC 7.
    const effectiveCwd = snapshot.cwd ?? meta?.lastProbedCwd ?? meta?.cwd ?? null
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
    const tmpPath = `${this.checkpointPath}.tmp`
    // Create temporary files privately before publishing the checkpoint.
    await fsPromises.writeFile(tmpPath, data, { mode: PRIVATE_FILE_MODE })
    // Creation mode does not tighten a temporary file left by an earlier crash.
    await tightenPathModeAsync(tmpPath, PRIVATE_FILE_MODE)
    // A transient AV lock here would otherwise disable the session's history until it exits.
    await renameFileWithWindowsRetryAsync(tmpPath, this.checkpointPath)
    await fsPromises.writeFile(this.logPath, encodeLogHeader(generation), {
      mode: PRIVATE_FILE_MODE
    })
    this.logGeneration = generation
    this.logBytes = LOG_HEADER_BYTES
    this.lastRecordedCwd = effectiveCwd
    if (meta?.lastProbedCwd !== undefined) {
      await updateTerminalHistoryProbedCwd(this.dir, null)
    }
    await clearTerminalHistoryRecoveryProtectionAsync(this.dir)
    return { result: 'committed' }
  }

  async recordProbedCwd(cwd: string): Promise<void> {
    await this.ready
    if (this.lastRecordedCwd === null) {
      const meta = await readTerminalHistoryMetaFromDirAsync(this.dir)
      if (this.lastRecordedCwd === null) {
        this.lastRecordedCwd = meta?.lastProbedCwd ?? meta?.cwd ?? null
      }
    }
    if (cwd === this.lastRecordedCwd) {
      return
    }
    await updateTerminalHistoryProbedCwd(this.dir, cwd)
    this.lastRecordedCwd = cwd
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
    } catch {
      // An unreadable log falls back to a fresh header using the checkpoint generation.
    }
    if (headerGeneration !== null) {
      this.logGeneration = headerGeneration
      this.logBytes = size
      return
    }
    this.logBytes = 0
    this.logGeneration = (await this.readCheckpointGenerationAsync()) ?? 0
  }

  private async readCheckpointGenerationAsync(): Promise<number | null> {
    try {
      const checkpoint = JSON.parse(await fsPromises.readFile(this.checkpointPath, 'utf-8'))
      return typeof checkpoint.generation === 'number' ? checkpoint.generation : null
    } catch {
      return null
    }
  }
}
