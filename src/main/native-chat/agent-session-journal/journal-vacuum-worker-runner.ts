import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './database/journal-domain-migrations'
import { removeDatabaseWithSidecars } from './database/journal-domain-vacuum-files'
import type {
  JournalDatabaseFileRevision,
  JournalDatabaseLogicalRevision
} from './database/journal-domain-vacuum-manifest'
import { JOURNAL_COMPACTION_V1_DONE } from './database/journal-domain-vacuum-verify'
import { journalVacuumWorkerSource } from './database/journal-vacuum-worker-source'

export type JournalVacuumWorkerOutcome =
  | {
      status: 'done'
      compactSize: number
      logicalRevision: JournalDatabaseLogicalRevision
      durationMs: number
    }
  | { status: 'stale'; reason: string }
  | { status: 'aborted' }

type WorkerMessage =
  | {
      type: 'done'
      compactSize: number
      logicalRevision: JournalDatabaseLogicalRevision
      durationMs: number
    }
  | { type: 'stale'; reason: string }
  | { type: 'error'; message: string }

function cleanupCompactBestEffort(path: string): void {
  try {
    removeDatabaseWithSidecars(path)
  } catch {
    /* Temp directory may already have been removed after process/test teardown. */
  }
}

/**
 * Runs a read-only `VACUUM INTO` + verification in a dedicated background worker thread.
 * Aborting resolves immediately and terminates the worker so live writes and shutdown never wait.
 */
export function runBackgroundJournalVacuumWorker(params: {
  sourcePath: string
  compactPath: string
  doneStamp: string
  expectedFileRevision: JournalDatabaseFileRevision
  signal: AbortSignal
}): Promise<JournalVacuumWorkerOutcome> {
  if (params.signal.aborted) {
    return Promise.resolve({ status: 'aborted' })
  }
  const worker = spawnWorkerThread(journalVacuumWorkerSource, {
    name: 'orca-journal-vacuum',
    eval: true,
    workerData: {
      sourcePath: params.sourcePath,
      compactPath: params.compactPath,
      doneKey: JOURNAL_COMPACTION_V1_DONE,
      doneStamp: params.doneStamp,
      expectedSchemaVersion: JOURNAL_DOMAIN_SCHEMA_VERSION,
      expectedFileRevision: params.expectedFileRevision
    }
  })
  // Never keep Electron/orcad alive on shutdown while an aborted native VACUUM INTO unwinds.
  worker.unref()

  return new Promise<JournalVacuumWorkerOutcome>((resolve, reject) => {
    let settled = false
    let result: JournalVacuumWorkerOutcome | undefined
    let failure: Error | undefined

    const onAbort = () => {
      void worker.terminate().catch(() => {})
      if (!settled) {
        settled = true
        resolve({ status: 'aborted' })
      }
    }
    params.signal.addEventListener('abort', onAbort, { once: true })

    worker.on('message', (msg: WorkerMessage) => {
      if (msg.type === 'done') {
        result = {
          status: 'done',
          compactSize: msg.compactSize,
          logicalRevision: msg.logicalRevision,
          durationMs: msg.durationMs
        }
      } else if (msg.type === 'stale') {
        result = { status: 'stale', reason: msg.reason }
      } else if (msg.type === 'error') {
        failure = new Error(msg.message)
      }
    })
    worker.on('error', (error) => {
      failure ??= error instanceof Error ? error : new Error(String(error))
    })
    worker.once('exit', (code) => {
      params.signal.removeEventListener('abort', onAbort)
      if (params.signal.aborted) {
        cleanupCompactBestEffort(params.compactPath)
        if (!settled) {
          settled = true
          resolve({ status: 'aborted' })
        }
        return
      }
      if (settled) {
        return
      }
      settled = true
      if (failure) {
        cleanupCompactBestEffort(params.compactPath)
        reject(failure)
        return
      }
      if (result) {
        resolve(result)
        return
      }
      cleanupCompactBestEffort(params.compactPath)
      reject(new Error(`background journal vacuum worker exited unexpectedly (${code})`))
    })
  })
}
