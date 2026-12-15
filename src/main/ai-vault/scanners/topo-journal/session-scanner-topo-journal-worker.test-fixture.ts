import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as TopoJournalWorker from './session-scanner-topo-journal-worker'

let client: TopoJournalWorker.TopoJournalSqliteWorkerClient | null = null

/** Mock factory body: route the journal worker API to a real reader thread running the source entry. */
export function realTopoJournalWorker(actual: typeof TopoJournalWorker): typeof TopoJournalWorker {
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const current = () => {
    client ??= new actual.TopoJournalSqliteWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'topo-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=topo-source']
        })
    })
    return client
  }
  return {
    ...actual,
    getTopoJournalSqliteClient: async () => current(),
    discoverTopoJournalRowsViaWorker: (args) => current().discover(args),
    parseTopoJournalSessionViaWorker: (args) => current().parse(args),
    captureTopoJournalSessionViaWorker: (args) => current().capture(args)
  }
}

export function disposeRealTopoJournalWorker(): void {
  client?.dispose()
  client = null
}
