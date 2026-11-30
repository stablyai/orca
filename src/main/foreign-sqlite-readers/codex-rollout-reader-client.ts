import { ForeignSqliteReaderLane } from './foreign-sqlite-reader-client'
import { FOREIGN_SQLITE_READER_ENTRY_FILENAME } from './foreign-sqlite-reader-entry-path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'

const rollouts = new ForeignSqliteReaderLane(
  'codexRollout',
  (value) => (typeof value === 'string' ? value : null),
  () => '',
  {
    workerFactory: () =>
      spawnWorkerThread(
        resolveWorkerThreadEntryPath(
          currentWorkerEntryLayout(__dirname),
          FOREIGN_SQLITE_READER_ENTRY_FILENAME
        ),
        { name: 'orca-foreign-sqlite-reader' }
      ),
    log: (message) => console.warn(message),
    timeoutMs: 10_000,
    idleTeardownMs: 30_000
  }
)

export function readIndexedCodexRollout(codexHome: string, threadId: string): Promise<string> {
  return rollouts.read(JSON.stringify([codexHome, threadId]), (id) => ({
    kind: 'codexRollout',
    id,
    codexHome,
    threadId
  }))
}
