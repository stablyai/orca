import { KeyedJsonRowCache } from '../../../sqlite/row-cache/keyed-json-row-cache'
import { classifyRowCacheFailure } from '../../../sqlite/row-cache/row-cache-failure'
import { RowCacheWalCheckpoints } from '../../../sqlite/row-cache/row-cache-wal-checkpoints'
import { openGitHubCacheRows } from './github-cache-database'
import type {
  GitHubCacheWriterRequest,
  GitHubCacheWriterResponse
} from './github-cache-writer-protocol'
import { errorMessage } from '../../../../shared/errors/error-message'

// No checkpoint thread: it would reopen the file after the save answered, past the drain.
// SQLite checkpoints on this writer thread instead, which is already off main.
const noCheckpointWorker = new RowCacheWalCheckpoints(null)

class PatchNeedsFullRowsError extends Error {}

/**
 * The writer thread's commit (tests run it in-process). Opening the cache (its WAL pragma included) and committing rows can wait seconds
 * on a loaded disk. The connection closes after every save, so no handle outlives a write: profile
 * maintenance, freeze and quit can move or remove the file once in-flight writes drain.
 */
export function commitGitHubCacheRows(
  request: GitHubCacheWriterRequest
): GitHubCacheWriterResponse {
  const rows =
    'kind' in request
      ? new KeyedJsonRowCache(request.path, {
          schemaVersion: request.schemaVersion,
          legacyPath: request.legacyPath,
          busyTimeoutMs: request.busyTimeoutMs,
          holdConnection: false,
          walCheckpoints: noCheckpointWorker
        })
      : openGitHubCacheRows(request.dataFile, {
          holdConnection: false,
          walCheckpoints: noCheckpointWorker
        })
  try {
    if ('kind' in request && 'changes' in request) {
      const requireFull = (): never => {
        throw new PatchNeedsFullRowsError()
      }
      rows.patch(new Map(request.changes), requireFull, {
        busyTimeoutMs: request.busyTimeoutMs,
        patchReadBaseline: true,
        reinsertKeys: request.reinsertKeys ? new Set(request.reinsertKeys) : undefined
      })
    } else {
      rows.write(request.rows, {
        busyTimeoutMs: request.busyTimeoutMs,
        importReceipt:
          'kind' in request ? request.importReceipt : (request.importedLegacyFileHash ?? undefined)
      })
    }
    return { id: request.id, ok: true }
  } catch (error) {
    if (error instanceof PatchNeedsFullRowsError) {
      return { id: request.id, ok: true, needsFullRows: true }
    }
    return {
      id: request.id,
      ok: false,
      error: errorMessage(error),
      busy: classifyRowCacheFailure(error) === 'busy'
    }
  } finally {
    rows.close()
  }
}
