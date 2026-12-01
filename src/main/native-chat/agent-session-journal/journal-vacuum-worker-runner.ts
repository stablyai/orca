import { spawn } from 'node:child_process'
import { constants as osConstants, setPriority } from 'node:os'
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
 * Runs a read-only `VACUUM INTO` + verification in a low-priority killable child process.
 * Aborting sends `SIGKILL` (or `TerminateProcess` on Windows) so native SQLite stops in
 * milliseconds, immediately releasing its WAL read mark and file handle before resolving.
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
  const child = spawn(process.execPath, ['-e', journalVacuumWorkerSource], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true
  })
  if (child.pid !== undefined) {
    try {
      setPriority(child.pid, osConstants.priority.PRIORITY_LOW)
    } catch {
      /* Priority lowering is best-effort on restricted containers/hosts. */
    }
  }

  return new Promise<JournalVacuumWorkerOutcome>((resolve, reject) => {
    let settled = false
    let result: JournalVacuumWorkerOutcome | undefined
    let failure: Error | undefined
    let stderr = ''

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 2048) {
        stderr += chunk.toString('utf8')
      }
    })

    const onAbort = () => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* Process may already have exited. */
      }
    }
    params.signal.addEventListener('abort', onAbort, { once: true })

    child.on('message', (msg: WorkerMessage) => {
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
    child.on('error', (error) => {
      failure ??= error
    })
    child.once('exit', (code, signal) => {
      params.signal.removeEventListener('abort', onAbort)
      if (settled) {
        return
      }
      settled = true
      if (params.signal.aborted) {
        cleanupCompactBestEffort(params.compactPath)
        resolve({ status: 'aborted' })
        return
      }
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
      const detail = stderr.trim() ? `: ${stderr.trim()}` : ''
      reject(
        new Error(
          `background journal vacuum worker exited unexpectedly (code=${code}, signal=${signal})${detail}`
        )
      )
    })

    child.send(
      {
        sourcePath: params.sourcePath,
        compactPath: params.compactPath,
        doneKey: JOURNAL_COMPACTION_V1_DONE,
        doneStamp: params.doneStamp,
        expectedSchemaVersion: JOURNAL_DOMAIN_SCHEMA_VERSION,
        expectedFileRevision: params.expectedFileRevision
      },
      (error) => {
        if (error && !params.signal.aborted) {
          failure ??= error
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
        }
      }
    )
  })
}
