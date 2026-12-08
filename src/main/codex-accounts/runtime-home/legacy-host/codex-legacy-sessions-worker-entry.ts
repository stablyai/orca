import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { runLegacySessionMigration, type LegacySessionMigrationInput } from './legacy-session-copy'

installWorkerSendLedger('orca-codex-legacy-sessions')

const port = parentPort
if (!port) {
  throw new Error('Codex legacy sessions worker requires a parent port.')
}

const PROGRESS_INTERVAL_MS = 500

function isLegacySessionMigrationInput(value: unknown): value is LegacySessionMigrationInput {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'managedAccountsRoot' in value &&
    typeof value.managedAccountsRoot === 'string' &&
    'managedHomes' in value &&
    Array.isArray(value.managedHomes) &&
    value.managedHomes.every((item) => typeof item === 'string') &&
    'runtimeHomePath' in value &&
    typeof value.runtimeHomePath === 'string' &&
    'diagnosticsPath' in value &&
    typeof value.diagnosticsPath === 'string'
  )
}

// Defer past module evaluation so UtilityWorkerHost observes LOADED before the sync copy starts.
setImmediate(() => {
  try {
    if (!isLegacySessionMigrationInput(workerData)) {
      throw new Error('Invalid Codex legacy session migration worker input.')
    }
    let lastProgressAt = performance.now()
    runLegacySessionMigration(workerData, {
      onProgress: () => {
        const now = performance.now()
        if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
          lastProgressAt = now
          port.postMessage({ type: 'progress' })
        }
      },
      onConflictCreated: (path) => {
        lastProgressAt = performance.now()
        port.postMessage({ type: 'conflict-created', path })
      }
    })
    port.postMessage({ type: 'done', ok: true })
  } catch (error) {
    port.postMessage({
      type: 'done',
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
})
