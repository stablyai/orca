import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { profileStateBackupTemporaryPath } from './profile-state-backup-temporary-files'
import { profileStateDatabaseFiles } from '../database/profile-state-storage-classification'
import { dirname, join } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { type ProfileStateBackupJob, writeProfileStateBackup } from './profile-state-backup-job'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const WORKER_FILENAME = 'profile-state-backup-worker-entry.js'
const BACKUP_TIMEOUT_MS = 10 * 60_000

export function resolveProfileStateBackupWorkerPath(moduleDir = __dirname): string {
  const entry = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(moduleDir), WORKER_FILENAME)
  // Rollup can place this launcher in a shared chunk beside the worker entries.
  return [entry, join(dirname(entry), '..', WORKER_FILENAME)].find(existsSync) ?? entry
}

export function runProfileStateBackup(
  job: ProfileStateBackupJob,
  signal?: AbortSignal,
  workerPath = resolveProfileStateBackupWorkerPath()
): Promise<void> {
  // Missing packaged entries must fail rather than block Electron's runtime thread.
  return process.versions.electron || existsSync(workerPath)
    ? runProfileStateBackupWorker(job, { workerPath, signal })
    : writeProfileStateBackup(job)
}

export async function runProfileStateBackupWorker(
  job: ProfileStateBackupJob,
  options: { workerPath?: string; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<void> {
  options.signal?.throwIfAborted()
  const temporaryPath = profileStateBackupTemporaryPath(job.targetPath)
  try {
    await new Promise<void>((resolve, reject) => {
      const workerPath = options.workerPath ?? resolveProfileStateBackupWorkerPath()
      const worker = spawnWorkerThread(workerPath, {
        name: 'orca-profile-state-backup',
        workerData: { ...job, temporaryPath },
        execArgv: []
      })
      let completed = false
      let failure: Error | undefined
      const terminate = (reason: Error): void => {
        failure ??= reason
        void worker.terminate().catch((error: unknown) => {
          failure = error instanceof Error ? error : new Error(String(error))
        })
      }
      const abort = (): void => terminate(new Error('Profile state backup cancelled'))
      options.signal?.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(
        () => terminate(new Error('Profile state backup worker timed out')),
        options.timeoutMs ?? BACKUP_TIMEOUT_MS
      )
      worker.on('message', (response: unknown) => {
        if (!isPlainRecord(response) || typeof response.ok !== 'boolean') {
          failure = new Error('Invalid profile state backup worker response')
        } else if (!response.ok) {
          failure = new Error(String(response.error))
        } else {
          completed = true
        }
      })
      worker.on('error', (error) => {
        failure = error instanceof Error ? error : new Error(String(error))
      })
      // Error responses do not prove the worker has closed its handles.
      worker.once('exit', (code) => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', abort)
        if (failure || code !== 0 || !completed) {
          reject(
            failure ?? new Error(`Profile state backup worker exited without completion (${code})`)
          )
        } else {
          resolve()
        }
      })
    })
  } finally {
    await Promise.all(
      profileStateDatabaseFiles(temporaryPath).map((path) => rm(path, { force: true }))
    )
  }
}
