import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import {
  DEFAULT_IDLE_TEARDOWN_MS,
  ForeignSqliteReaderLane,
  READ_TIMEOUT_MS
} from './foreign-sqlite-reader-lane'
import {
  codexThreadStatesUnreadable,
  parseCodexThreadStatesRead,
  type CodexThreadStatesQuery,
  type CodexThreadStatesRead
} from './codex-thread-states-result'

export type CodexThreadStatesReader = {
  read: (query: CodexThreadStatesQuery) => Promise<CodexThreadStatesRead>
  dispose: () => void
}

/** Its own lane and worker: Session History waits on this read, so it never queues behind other readers. */
export function createCodexThreadStatesReader(
  workerFactory: WorkerThreadFactory
): CodexThreadStatesReader {
  const lane = new ForeignSqliteReaderLane(
    'codexThreadStates',
    parseCodexThreadStatesRead,
    codexThreadStatesUnreadable,
    {
      workerFactory,
      log: (message) => console.warn(message),
      timeoutMs: READ_TIMEOUT_MS.codexThreadStates,
      idleTeardownMs: DEFAULT_IDLE_TEARDOWN_MS
    }
  )
  return {
    read: (query) =>
      lane.read(
        JSON.stringify([
          query.codexHome,
          query.sqliteHomeEnv,
          query.threadIds,
          query.appThreads === true
        ]),
        (id) => ({
          id,
          kind: 'codexThreadStates',
          codexHome: query.codexHome,
          sqliteHomeEnv: query.sqliteHomeEnv,
          threadIds: query.threadIds,
          appThreads: query.appThreads === true
        })
      ),
    dispose: () => lane.dispose()
  }
}
