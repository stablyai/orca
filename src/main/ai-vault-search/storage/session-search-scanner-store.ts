import { existsSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  SessionSearchManagedStore,
  SessionSearchStoreFactory
} from '../indexing/session-search-indexer-options'
import { SessionSearchWorkerStore } from '../worker/session-search-worker-store'
import { createAiVaultScanCancelledError } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import { SessionSearchDirectStore } from './session-search-direct-store'

// Large repairs must publish atomically. Keep that transaction off the scanner IPC thread.
function needsRepairWorker(path: string): boolean {
  if (path === ':memory:' || !existsSync(path)) {
    return false
  }
  let db: SyncDatabase | undefined
  try {
    db = new SyncDatabase(path, { readonly: true, fileMustExist: true, timeout: 0 })
    return !db
      .prepare(`SELECT 1 FROM meta WHERE key = 'cjk_search_files_version' AND value = '3'
        AND NOT EXISTS(SELECT 1 FROM cjk_unchecked_messages)
        AND NOT EXISTS(SELECT 1 FROM cjk_rebuild_sessions)`)
      .get()
  } catch {
    // Legacy databases lack the tracking tables. The worker owns migration and recovery.
    return true
  } finally {
    db?.close()
  }
}

export const createScannerSearchStore: SessionSearchStoreFactory = ({
  databasePath,
  onError,
  onInvalidated
}) => {
  // Consumers keep the same store for the life of the indexer. A v8 writer
  // can leave new work after construction, even between two scan passes.
  const direct = new SessionSearchDirectStore(databasePath, onError, onInvalidated)
  let active: SessionSearchManagedStore = direct
  let closed = false
  let preparing: Promise<void> | undefined
  async function prepareStore(): Promise<void> {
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
    await active.prepare()
  }
  async function prepare(phase?: 'initialize'): Promise<void> {
    preparing ??= prepareStore().finally(() => {
      preparing = undefined
    })
    try {
      await preparing
    } catch (error) {
      // Only startup can mount the independent reader in degraded mode.
      // A failed sweep or purge must propagate so the full pass gets retried.
      if (
        phase === 'initialize' &&
        !closed &&
        active !== direct &&
        !active.acceptingReads &&
        existsSync(databasePath)
      ) {
        onError(error)
        return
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
    updateSessionCwds: (updates) => active.updateSessionCwds(updates),
    async purgeOlderThan(cutoff, signal) {
      await prepare()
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
