import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as OrcaJournalWorker from './session-scanner-orca-journal-worker'

let client: OrcaJournalWorker.OrcaJournalSqliteWorkerClient | null = null

/** Mock factory body: route the journal worker API to a real reader thread running the source entry. */
export function realOrcaJournalWorker(actual: typeof OrcaJournalWorker): typeof OrcaJournalWorker {
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const current = () => {
    client ??= new actual.OrcaJournalSqliteWorkerClient({
      workerFactory: (workerData) =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'orca-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=orca-source'],
          ...(workerData ? { workerData } : {})
        })
    })
    return client
  }
  return {
    ...actual,
    getOrcaJournalSqliteClient: async () => current(),
    discoverOrcaJournalRowsViaWorker: (args) => current().discover(args),
    parseOrcaJournalSessionViaWorker: (args) => current().parse(args),
    captureOrcaJournalSessionViaWorker: (args) => current().capture(args)
  }
}

export function disposeRealOrcaJournalWorker(): void {
  client?.dispose()
  client = null
}
