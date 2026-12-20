import {
  isCodexThreadMetadata,
  CODEX_HISTORY_LOOKUP_TIMEOUT_MS,
  type CodexThreadMetadata
} from '../codex/history/index/codex-thread-metadata'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { codexStateAbsent, isSqliteSharePath } from './foreign-sqlite-presence'
import { locateForeignSqliteReaderEntry } from './foreign-sqlite-reader-entry-path'
import { ForeignSqliteReaderLane, whenAbsent } from './foreign-sqlite-reader-lane'

// The scanner cannot load the general reader client's Zod graph.
type Rows = CodexThreadMetadata[] | undefined
let lane: ForeignSqliteReaderLane<Rows> | undefined
let requestId = 0

function parseRows(result: unknown): Rows {
  if (
    !result ||
    typeof result !== 'object' ||
    !('kind' in result) ||
    result.kind !== 'ok' ||
    !('metadata' in result) ||
    !Array.isArray(result.metadata) ||
    !result.metadata.every(isCodexThreadMetadata)
  ) {
    return
  }
  return result.metadata
}

function createLane(entry: string): ForeignSqliteReaderLane<Rows> {
  const kind = 'codexStateDbIndexedThreads'
  const settings = ForeignSqliteReaderLane.settingsFactory({
    timeoutMs: CODEX_HISTORY_LOOKUP_TIMEOUT_MS,
    workerFactory: () => spawnWorkerThread(entry, { name: 'orca-foreign-sqlite-reader' })
  })
  return new ForeignSqliteReaderLane<Rows>(kind, parseRows, () => undefined, settings(kind))
}

export async function readCodexHistoryMetadata(
  codexHomePath: string,
  threadIds: readonly string[]
): Promise<Rows> {
  if (process.platform === 'win32' && isSqliteSharePath(codexHomePath)) {
    return
  }
  if (!lane) {
    const entry = await locateForeignSqliteReaderEntry(__dirname)
    if (!entry) {
      return
    }
    lane ??= createLane(entry)
  }
  const sqliteHomeEnv = process.env.CODEX_SQLITE_HOME ?? null
  return lane.read(
    String(++requestId),
    (id) => ({
      id,
      kind: 'codexStateDbIndexedThreads',
      codexHomePath,
      sqliteHomeEnv,
      threadIds,
      includeMetadata: true
    }),
    whenAbsent<Rows>(() => codexStateAbsent({ codexHomePath, sqliteHomeEnv }), undefined)
  )
}
