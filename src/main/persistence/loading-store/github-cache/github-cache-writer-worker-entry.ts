import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { classifyRowCacheFailure } from '../../../sqlite/row-cache/row-cache-failure'
import { openGitHubCacheRows } from './github-cache-database'
import type {
  GitHubCacheWriterRequest,
  GitHubCacheWriterResponse
} from './github-cache-writer-protocol'

/**
 * Worker only. Opening the cache (its WAL pragma included) and committing rows can wait seconds
 * on a loaded disk. The connection closes after every save, so no handle outlives a write: profile
 * maintenance, freeze and quit can move or remove the file once in-flight writes drain.
 */
export function writeGitHubCacheRowsInWorker(
  request: GitHubCacheWriterRequest
): GitHubCacheWriterResponse {
  const rows = openGitHubCacheRows(request.dataFile)
  try {
    rows.write(request.rows, {
      busyTimeoutMs: request.busyTimeoutMs,
      importReceipt: request.importedLegacyFileHash ?? undefined
    })
    return { id: request.id, ok: true }
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      busy: classifyRowCacheFailure(error) === 'busy'
    }
  } finally {
    rows.close()
  }
}

// Imported without a parent port only by its test.
const port = parentPort
if (port) {
  installWorkerSendLedger('orca-github-cache-writer')
  port.on('message', (request: GitHubCacheWriterRequest) => {
    port.postMessage(writeGitHubCacheRowsInWorker(request))
  })
}
