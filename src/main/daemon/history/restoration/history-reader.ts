import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { access, readdir, stat } from 'node:fs/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import type { TerminalCheckpointFile } from '../../protocol/daemon-checkpoint-file'
import { getHistorySessionDirName } from '../storage/history-paths'
import { decodeTerminalHistoryLog, LOG_HEADER_BYTES } from '../storage/terminal-history-log'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  isTerminalHistoryContentError,
  readTerminalHistoryBufferAsync
} from '../storage/terminal-history-file-reader'
import { detectColdRestoreFromLegacyScrollback } from './terminal-history-legacy-scrollback-restore'
import { TERMINAL_HISTORY_LOG_MAX_BYTES } from '../storage/terminal-history-file-limits'
import {
  retainNewestRestorableTerminalHistorySessions,
  type RestorableTerminalHistorySession
} from './terminal-history-restorable-retention'
import {
  hasTerminalHistoryRecoveryProtection,
  hasTerminalHistoryRecoveryProtectionAsync,
  isTerminalHistoryQuarantineEntry
} from '../storage/terminal-history-recovery-quarantine'
import { isTerminalHistoryPendingDeleteEntry } from '../storage/terminal-history-session-tombstone'
import {
  readTerminalHistoryMeta,
  readTerminalHistoryMetaAsync,
  type SessionMeta,
  type SessionMetaRead
} from '../storage/terminal-history-metadata'
import {
  coldRestoreInfoFromIncrementalLog,
  CUT_LOG_SEQ,
  coldRestoreInfoFromSnapshot,
  type ColdRestoreDetection,
  type ColdRestoreInfo,
  type IncrementalLogReplayContinuation,
  type IncrementalLogRestore
} from './terminal-history-cold-restore-info'
import { readTerminalHistoryCheckpoint } from './terminal-history-checkpoint-reader'
import { openDirectorySync, type DirectoryHandle } from '#shared/open-directory'
import {
  probeRestorableTerminalHistoryAsync,
  type RestorableHistoryProbe
} from './terminal-history-probe'

// Serialize restore replays so parallel pane mounts cannot multiply main-process work per turn.
const coldRestoreReplaySemaphore = new PrioritySemaphore(1)

type ColdRestoreDetectionOptions = {
  ignoreCleanEnd?: boolean
  wslDistro?: string
  /** For a save that replaces the files: rows it could not read would be lost. */
  throwIfLocked?: boolean
  /** A refused append can leave all or part of its batch in the log. */
  withoutBatchSeq?: number
  /** The log is known to lack its end, even if it reads as complete. */
  isLogCut?: boolean
  /** A take number that another shell counted says nothing about this one's output. */
  runningShell?: { id: string | undefined }
  /** Offered the log replay instead of its serialization; a taken-over replay detects nothing. */
  continueLogReplay?: IncrementalLogReplayContinuation
}

export class TerminalHistoryLockedError extends Error {
  readonly code = 'EBUSY'
}

/** Files of another shell hold none of the running shell's takes; an unreadable end stays unproven. */
function ownTakeSeq(savedSeq: number | undefined): number {
  return savedSeq === CUT_LOG_SEQ ? CUT_LOG_SEQ : 0
}

function readForShell(
  savedShellId: string | undefined,
  { runningShell, continueLogReplay }: ColdRestoreDetectionOptions = {}
): {
  ownTakes: (info: ColdRestoreInfo) => ColdRestoreInfo
  continueLogReplay?: IncrementalLogReplayContinuation
} {
  if (!runningShell || (savedShellId && savedShellId === runningShell.id)) {
    return { ownTakes: (info) => info, continueLogReplay }
  }
  if (!savedShellId || !runningShell.id) {
    return {
      ownTakes: (info) => ({ ...info, isShellUnknown: true }),
      continueLogReplay:
        continueLogReplay &&
        ((replayed) => continueLogReplay({ ...replayed, isShellUnknown: true }))
    }
  }
  return {
    ownTakes: (info) => ({
      ...info,
      pendingOutputSeq: ownTakeSeq(info.pendingOutputSeq),
      lastReadSeq: 0
    }),
    continueLogReplay:
      continueLogReplay &&
      ((replayed) =>
        continueLogReplay({ ...replayed, lastBatchSeq: ownTakeSeq(replayed.lastBatchSeq) }))
  }
}

export class HistoryReader {
  private basePath: string

  constructor(basePath: string) {
    this.basePath = basePath
  }

  // Check small metadata before paying for checkpoint parsing and log replay.
  probeRestorableHistory(sessionId: string): RestorableHistoryProbe {
    if (hasTerminalHistoryRecoveryProtection(this.basePath, sessionId)) {
      return { status: 'unreadable', sessionId }
    }
    const metaRead = this.readMetaState(sessionId)
    if (metaRead.status === 'unreadable') {
      return { status: 'unreadable', sessionId }
    }
    return metaRead.status === 'missing' || metaRead.meta.endedAt !== null
      ? { status: 'none' }
      : { status: 'restorable', sessionId }
  }

  probeRestorableHistoryAsync(sessionId: string): Promise<RestorableHistoryProbe> {
    return probeRestorableTerminalHistoryAsync(this.basePath, sessionId)
  }

  hasRestorableHistory(sessionId: string): boolean {
    return this.probeRestorableHistory(sessionId).status !== 'none'
  }

  async detectColdRestore(
    sessionId: string,
    opts?: ColdRestoreDetectionOptions
  ): Promise<ColdRestoreInfo | null> {
    const detection = await this.detectColdRestoreState(sessionId, opts)
    if (opts?.throwIfLocked && 'couldNotRead' in detection) {
      throw new TerminalHistoryLockedError()
    }
    return detection.status === 'restored' ? detection.restoreInfo : null
  }

  async detectColdRestoreState(
    sessionId: string,
    opts?: ColdRestoreDetectionOptions
  ): Promise<ColdRestoreDetection> {
    if (await hasTerminalHistoryRecoveryProtectionAsync(this.basePath, sessionId)) {
      return { status: 'unreadable', sessionId }
    }
    const metaRead = await readTerminalHistoryMetaAsync(this.basePath, sessionId)
    if (metaRead.status === 'missing') {
      // A folder that is away may come back with all its rows.
      if (opts?.throwIfLocked && (await this.isSessionFolderMissing(sessionId))) {
        throw new TerminalHistoryLockedError()
      }
      return { status: 'none' }
    }
    if (metaRead.status === 'unreadable') {
      return { ...metaRead, sessionId }
    }
    const meta = metaRead.meta
    // An exit can set endedAt after the spawn probe; honor eligibility already established by the caller.
    if (meta.endedAt !== null && !opts?.ignoreCleanEnd) {
      return { status: 'none' }
    }

    const sessionDir = join(this.basePath, getHistorySessionDirName(sessionId))
    const checkpointPath = join(sessionDir, 'checkpoint.json')
    const checkpointRead = await readTerminalHistoryCheckpoint(checkpointPath)
    const checkpoint = checkpointRead.status === 'readable' ? checkpointRead.checkpoint : null
    const checkpointReadFailed = checkpointRead.status === 'unreadable'

    const { ownTakes, continueLogReplay } = readForShell(
      checkpoint ? checkpoint.shellId : meta.shellId,
      opts
    )

    // Incremental logs contain newer output than the last full checkpoint.
    const logRestore = await this.restoreFromIncrementalLog(
      sessionId,
      sessionDir,
      meta,
      checkpoint,
      opts?.wslDistro,
      continueLogReplay,
      opts
    )
    const isOnlyCutShort =
      logRestore.isOnlyCutShort && !checkpointReadFailed ? { isOnlyCutShort: true as const } : {}
    const couldNotRead =
      (checkpointRead.status !== 'readable' && checkpointRead.couldNotRead) ||
      logRestore.couldNotRead
        ? { couldNotRead: true as const }
        : {}
    if (opts?.throwIfLocked && couldNotRead.couldNotRead) {
      throw new TerminalHistoryLockedError()
    }
    if (logRestore.continued) {
      return { status: 'none' }
    }
    if (logRestore.restoreInfo) {
      return {
        status: 'restored',
        sessionId,
        restoreInfo: ownTakes(logRestore.restoreInfo),
        hasUnreadableRecovery: checkpointReadFailed || logRestore.readFailed,
        ...isOnlyCutShort,
        ...couldNotRead,
        ...(logRestore.cwdFromSpawn ? { cwdFromSpawn: true } : {})
      }
    }

    if (!checkpoint) {
      // Legacy scrollback remains usable when a checkpoint is absent or corrupt.
      const legacyPath = join(sessionDir, 'scrollback.bin')
      const legacyExists = existsSync(legacyPath)
      const legacyRestore = await detectColdRestoreFromLegacyScrollback(
        this.basePath,
        sessionId,
        meta
      )
      if (legacyRestore) {
        return {
          status: 'restored',
          sessionId,
          restoreInfo: legacyRestore,
          hasUnreadableRecovery: checkpointReadFailed || logRestore.readFailed,
          ...couldNotRead,
          cwdFromSpawn: true
        }
      }
      return checkpointReadFailed || logRestore.readFailed || legacyExists
        ? // The legacy reader does not say why it failed.
          {
            status: 'unreadable',
            sessionId,
            ...couldNotRead,
            ...(legacyExists ? { couldNotRead: true } : {})
          }
        : { status: 'none' }
    }

    const cwd = meta.lastProbedCwd ?? checkpoint.cwd ?? null
    return {
      status: 'restored',
      sessionId,
      restoreInfo: ownTakes({
        ...coldRestoreInfoFromSnapshot(checkpoint, cwd, meta),
        ...(logRestore.readFailed
          ? { pendingOutputSeq: CUT_LOG_SEQ, lastReadSeq: checkpoint.pendingOutputSeq }
          : {})
      }),
      hasUnreadableRecovery: logRestore.readFailed,
      ...isOnlyCutShort,
      ...couldNotRead,
      ...(cwd === null ? { cwdFromSpawn: true } : {})
    }
  }

  /** Changes whenever the saved history does. */
  async historyVersion(sessionId: string): Promise<string> {
    const dir = join(this.basePath, getHistorySessionDirName(sessionId))
    const files = ['meta.json', 'checkpoint.json', 'output.log'].map((name) =>
      stat(join(dir, name)).then(
        ({ ino, size, mtimeMs }) => `${ino}:${size}:${mtimeMs}`,
        (error: unknown) => (isFileMissing(error) ? 'missing' : 'unreadable')
      )
    )
    return (await Promise.all(files)).join('|')
  }

  /** Only this terminal's folder is gone; a missing folder of all terminals can come back with every row. */
  async isOnlySessionFolderMissing(sessionId: string): Promise<boolean> {
    return (
      (await this.isSessionFolderMissing(sessionId)) &&
      (await readdir(this.basePath).then(
        () => true,
        () => false
      ))
    )
  }

  async isSessionFolderMissing(sessionId: string): Promise<boolean> {
    const dir = join(this.basePath, getHistorySessionDirName(sessionId))
    return isFileMissing(await access(dir).catch((error: unknown) => error))
  }

  listRestorable(): string[] {
    if (!existsSync(this.basePath)) {
      return []
    }

    let directory: DirectoryHandle
    try {
      directory = openDirectorySync(this.basePath)
    } catch {
      return []
    }

    const sessions = function* (
      reader: HistoryReader
    ): Generator<RestorableTerminalHistorySession> {
      let order = 0
      while (true) {
        const entry = directory.readSync()
        if (!entry) {
          return
        }
        if (!entry.isDirectory()) {
          continue
        }
        if (
          isTerminalHistoryQuarantineEntry(entry.name) ||
          isTerminalHistoryPendingDeleteEntry(entry.name)
        ) {
          continue
        }
        let sessionId: string
        try {
          sessionId = decodeURIComponent(entry.name)
        } catch {
          continue
        }
        const meta = reader.readMeta(sessionId)
        if (meta && meta.endedAt === null) {
          const parsedStartedAt = Date.parse(meta.startedAt)
          yield {
            sessionId,
            startedAtMs: Number.isFinite(parsedStartedAt) ? parsedStartedAt : 0,
            order
          }
          order += 1
        }
      }
    }

    try {
      return retainNewestRestorableTerminalHistorySessions(sessions(this))
    } catch {
      return []
    } finally {
      try {
        directory.closeSync()
      } catch {
        // Best effort after a directory read failure.
      }
    }
  }

  private async restoreFromIncrementalLog(
    sessionId: string,
    sessionDir: string,
    meta: SessionMeta,
    checkpoint: TerminalCheckpointFile | null,
    wslDistro?: string,
    continueLogReplay?: IncrementalLogReplayContinuation,
    known?: Pick<ColdRestoreDetectionOptions, 'withoutBatchSeq' | 'isLogCut'>
  ): Promise<IncrementalLogRestore> {
    const logPath = join(sessionDir, 'output.log')
    try {
      // Header-only final logs need no replay slot and must not queue teardown behind startup restores.
      if ((await stat(logPath)).size <= LOG_HEADER_BYTES) {
        return { restoreInfo: null, readFailed: false }
      }
    } catch {
      const failure: unknown = await access(logPath).catch((error: unknown) => error)
      return {
        restoreInfo: null,
        readFailed: failure === undefined,
        ...(isFileMissing(failure) ? {} : { couldNotRead: true })
      }
    }
    const release = await coldRestoreReplaySemaphore.acquire(0)
    try {
      let logBuffer: Buffer
      try {
        logBuffer = await readTerminalHistoryBufferAsync(logPath, TERMINAL_HISTORY_LOG_MAX_BYTES)
      } catch (error) {
        return {
          restoreInfo: null,
          readFailed: true,
          ...(isTerminalHistoryContentError(error) ? {} : { couldNotRead: true })
        }
      }
      const log = decodeTerminalHistoryLog(logBuffer)
      if (!log) {
        return { restoreInfo: null, readFailed: true }
      }
      if (known?.isLogCut) {
        log.truncatedTail = true
        log.cutBatchSeq ??= log.batches.at(-1)?.seq
      }
      if (known?.withoutBatchSeq !== undefined) {
        log.batches = log.batches.filter((batch) => batch.seq !== known.withoutBatchSeq)
      }
      if (log.batches.length === 0) {
        const extendsCheckpoint = checkpoint !== null && log.generation === checkpoint.generation
        return {
          restoreInfo: null,
          readFailed: true,
          ...(log.endsInRecordStart && extendsCheckpoint ? { isOnlyCutShort: true } : {})
        }
      }
      // A mismatched generation cannot extend this checkpoint; replay would duplicate or corrupt output.
      if (checkpoint) {
        if (typeof checkpoint.generation !== 'number' || log.generation !== checkpoint.generation) {
          return { restoreInfo: null, readFailed: false }
        }
      } else if (log.generation !== 0) {
        return { restoreInfo: null, readFailed: true }
      }

      return await coldRestoreInfoFromIncrementalLog({
        sessionId,
        meta,
        checkpoint,
        log,
        wslDistro,
        continueLogReplay
      })
    } finally {
      release()
    }
  }

  private readMeta(sessionId: string): SessionMeta | null {
    const metaRead = this.readMetaState(sessionId)
    return metaRead.status === 'readable' ? metaRead.meta : null
  }

  private readMetaState(sessionId: string): SessionMetaRead {
    return readTerminalHistoryMeta(this.basePath, sessionId)
  }
}
