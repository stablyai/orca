import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  isCodexThreadMetadata,
  type CodexThreadMetadata
} from '../codex/history/index/codex-thread-metadata'
import { admitWslTranscriptPath } from '../native-chat/transcript-filesystem/wsl-transcript-running-admission'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { codexStateAbsent } from './foreign-sqlite-presence'
import { locateForeignSqliteReaderEntry } from './foreign-sqlite-reader-entry-path'
import { ForeignSqliteReaderLane, whenAbsent } from './foreign-sqlite-reader-lane'

// The scanner cannot load the general reader client's Zod graph. Keep WSL reads off the host queue.
type Rows = CodexThreadMetadata[] | undefined
const lanes: Partial<Record<'host' | 'wsl', ForeignSqliteReaderLane<Rows>>> = {}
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
    workerFactory: () => spawnWorkerThread(entry, { name: 'orca-foreign-sqlite-reader' })
  })
  return new ForeignSqliteReaderLane<Rows>(kind, parseRows, () => undefined, settings(kind))
}

export async function readCodexHistoryMetadata(
  codexHomePath: string,
  threadIds: readonly string[]
): Promise<Rows> {
  const wsl = isWslUncPath(codexHomePath)
  if (wsl) {
    await admitWslTranscriptPath(codexHomePath)
  }
  const route = wsl ? 'wsl' : 'host'
  if (!lanes[route]) {
    const entry = await locateForeignSqliteReaderEntry(__dirname)
    if (!entry) {
      return
    }
    lanes[route] ??= createLane(entry)
  }
  const sqliteHomeEnv = wsl ? null : (process.env.CODEX_SQLITE_HOME ?? null)
  return lanes[route].read(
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
