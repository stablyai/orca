import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'

export type SpeechMigrationFile = { path: string; digest: string; source?: string }

export function prepareSpeechMigrationFile(
  file: SpeechMigrationFile,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'speech-migration-worker-entry.js'
  )
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(entry, { name: 'orca-speech-migration', workerData: file })
    const cancel = () => worker.postMessage('cancel')
    signal.addEventListener('abort', cancel, { once: true })
    let verified = false
    let failure: Error | undefined
    worker.once('message', (result) => {
      verified = result === true
      if (typeof result === 'string') {
        failure = new Error(result)
      }
    })
    worker.once('error', (error) => {
      failure = error
    })
    // Wait for the worker to release Windows file handles before replacing or deleting the directory.
    worker.once('exit', (code) => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted || failure || !verified || code !== 0) {
        reject(signal.reason ?? failure ?? new Error('Speech model migration interrupted'))
      } else {
        resolve()
      }
    })
  })
}
