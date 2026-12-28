import { existsSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  SessionSearchManagedStore,
  SessionSearchStoreFactory
} from '../indexing/session-search-indexer-options'
import { SessionSearchWorkerStore } from '../worker/session-search-worker-store'
import { createAiVaultScanCancelledError } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import {
  deleteExpiredSearchFiles,
  drainOrphanedMessages,
  RETENTION_DELETE_ROWS_PER_STEP
} from './session-search-retention-delete'
import { readIndexGeneration } from './session-search-index-generation'
import { SessionSearchFileRecords } from './session-search-file-records'
import type { DiscoverDeletedSources } from './session-search-store-types'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { CJK_SEARCH_FILES_VERSION, SESSION_SEARCH_SCHEMA_VERSION } from './session-search-schema'
import { SessionSearchDirectStore } from './session-search-direct-store'

// Large repairs must publish atomically. Keep that transaction off the scanner IPC thread.
function needsRepairWorker(path: string): boolean {
  if (path === ':memory:' || !existsSync(path)) {
    return false
  }
  return !readCache(path, (db) =>
    Boolean(
      db
        .prepare(`SELECT 1 FROM meta WHERE key = 'cjk_search_files_version' AND value = ?
          AND NOT EXISTS(SELECT 1 FROM cjk_unchecked_messages)
          AND NOT EXISTS(SELECT 1 FROM cjk_rebuild_sessions)`)
        .get(String(CJK_SEARCH_FILES_VERSION))
    )
  )
}

function hasCurrentSchema(db: SyncDatabase): boolean {
  const version = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()
  return version?.value === String(SESSION_SEARCH_SCHEMA_VERSION)
}

function readCache(path: string, check: (db: SyncDatabase) => boolean): boolean {
  try {
    const db = new SyncDatabase(path, { readonly: true, fileMustExist: true, timeout: 0 })
    try {
      return check(db)
    } finally {
      db.close()
    }
  } catch {
    // An unavailable or legacy cache cannot prove it is safe to read.
    return false
  }
}

type RetentionSweep = {
  cutoff: number | null
  signal?: AbortSignal
  discoverDeleted?: DiscoverDeletedSources
}

async function retireMissingSources(
  db: SyncDatabase,
  discover: DiscoverDeletedSources,
  stopped: () => boolean
): Promise<void> {
  const records = new SessionSearchFileRecords(db)
  let generation = readIndexGeneration(db)
  const sessions = new Map(records.files().map((row) => [row.path, row.sessionRowId]))
  if (!sessions.size) {
    return
  }
  const deleted = await discover([...sessions.keys()])
  for (let i = 0; i < deleted.length; i += RETENTION_DELETE_ROWS_PER_STEP) {
    await yieldToEventLoop()
    if (stopped()) {
      return
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      // Another writer may have refreshed a path while discovery was awaiting I/O.
      if (readIndexGeneration(db) !== generation) {
        db.exec('ROLLBACK')
        return
      }
      for (const path of deleted.slice(i, i + RETENTION_DELETE_ROWS_PER_STEP)) {
        if (!sessions.has(path)) {
          continue
        }
        const session = sessions.get(path)
        if (session != null) {
          records.deleteSession(session)
        }
        records.deleteFile(path)
      }
      generation = readIndexGeneration(db)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

async function purgeExistingCache(
  path: string,
  sweep: RetentionSweep,
  stopped: () => boolean
): Promise<void> {
  if (stopped() || !existsSync(path)) {
    return
  }
  const db = new SyncDatabase(path, { fileMustExist: true, timeout: 0 })
  try {
    if (hasCurrentSchema(db)) {
      if (sweep.cutoff !== null) {
        await deleteExpiredSearchFiles(db, sweep.cutoff, stopped)
      }
      if (sweep.discoverDeleted && !stopped()) {
        await retireMissingSources(db, sweep.discoverDeleted, stopped)
        await drainOrphanedMessages(db, stopped)
      }
    }
  } finally {
    db.close()
  }
}

export const createScannerSearchStore: SessionSearchStoreFactory = ({
  databasePath,
  onError,
  onInvalidated
}) => {
  // Consumers keep the same store for the life of the indexer. A pre-CJK writer
  // can leave new work after construction, even between two scan passes.
  const direct = new SessionSearchDirectStore(databasePath, onError, onInvalidated)
  let active: SessionSearchManagedStore = direct
  let closed = false
  let preparing: Promise<void> | undefined
  async function prepareStore(sweep?: RetentionSweep): Promise<void> {
    if (closed) {
      throw createAiVaultScanCancelledError()
    }
    if (active === direct) {
      if (direct.acceptingReads || !needsRepairWorker(databasePath)) {
        await direct.prepare()
        if (closed || !direct.hasPendingRepair()) {
          return
        }
      }
      direct.close()
      active = new SessionSearchWorkerStore(databasePath, onError, onInvalidated)
      active.setRetentionCutoffMs(direct.retentionCutoff)
      onInvalidated()
      await direct.retired()
    }
    try {
      await active.prepare()
    } catch (error) {
      if (
        sweep &&
        (sweep.cutoff !== null || sweep.discoverDeleted) &&
        !closed &&
        !active.acceptingReads
      ) {
        // Never open a second writer alongside a repair or run migrations on the scanner.
        await active.retired()
        const stopped = () =>
          closed || sweep.signal?.aborted === true || sweep.cutoff !== active.retentionCutoff
        await purgeExistingCache(databasePath, sweep, stopped).catch(onError)
      }
      throw error
    }
  }
  async function prepare(phase?: 'initialize' | RetentionSweep): Promise<void> {
    preparing ??= prepareStore(phase === 'initialize' ? undefined : phase).finally(() => {
      preparing = undefined
    })
    try {
      await preparing
    } catch (error) {
      // Only startup can mount the independent reader in degraded mode.
      // A failed sweep or purge must propagate so the full pass gets retried.
      if (phase === 'initialize' && !closed && active !== direct && !active.acceptingReads) {
        await active.retired()
        if (!closed && readCache(databasePath, hasCurrentSchema)) {
          onError(error)
          return
        }
      }
      throw error
    }
  }
  return {
    prepare,
    get acceptingReads() {
      return active.acceptingReads
    },
    get generation() {
      return active.generation
    },
    get retentionCutoff() {
      return active.retentionCutoff
    },
    setRetentionCutoffMs: (value) => active.setRetentionCutoffMs(value),
    committedStat: (path) => active.committedStat(path),
    indexedFile: (...args) => active.indexedFile(...args),
    coversTranscript: (candidate) => active.coversTranscript(candidate),
    resumableCursor: (candidate) => active.resumableCursor(candidate),
    beginWrite: (...args) => active.beginWrite(...args),
    writeCommitted: (candidate) => active.writeCommitted(candidate),
    reportWriteFailure: (error) => active.reportWriteFailure(error),
    files: () => active.files(),
    setFileState: (...args) => active.setFileState(...args),
    stateCounts: (...args) => active.stateCounts(...args),
    removeFile: (path) => active.removeFile(path),
    updateAntigravitySessions: (update) => active.updateAntigravitySessions(update),
    async purgeOlderThan(cutoff, signal, discoverDeleted) {
      await prepare({ cutoff, signal, discoverDeleted })
      await active.purgeOlderThan(cutoff, signal)
    },
    flush: () => active.flush(),
    shrinkMemory: () => active.shrinkMemory?.(),
    close() {
      closed = true
      active.close()
    },
    async retired() {
      await preparing?.catch(() => undefined)
      await active.retired()
    }
  }
}
