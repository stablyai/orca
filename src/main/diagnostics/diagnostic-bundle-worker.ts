import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import type { CollectBundleOptions, CollectedBundle } from '../observability/bundle'

export function collectBundleInWorker(options: CollectBundleOptions): Promise<CollectedBundle> {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'diagnostic-bundle-worker-entry.js'
  )
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(entry, { name: 'orca-diagnostic-bundle', workerData: options })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) =>
      reject(new Error(`Diagnostic collection exited without a result (${code})`))
    )
  })
}
