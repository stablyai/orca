// One-shot thread: runs the whole database open (pragmas, schema, migrations, backfills) on its own
// connection, so main's later open of the same file finds nothing left to do.
import { existsSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { OrchestrationDb } from '../orchestration-db'
import type {
  OrchestrationDbOpenData,
  OrchestrationDbOpenResult
} from './orchestration-db-open-protocol'

installWorkerSendLedger('orca-orchestration-db-open')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the starter always passes this shape.
const { path, done } = workerData as OrchestrationDbOpenData
const startedAt = performance.now()
let result: OrchestrationDbOpenResult
try {
  // No file yet: a first launch creates it on first use, as before.
  if (existsSync(path)) {
    new OrchestrationDb(path).close()
  }
  result = { ok: true, ms: Math.round(performance.now() - startedAt) }
} catch (error) {
  result = { ok: false, error: error instanceof Error ? error.message : String(error) }
} finally {
  // Before the reply: a main thread blocked in waitSync cannot read messages.
  Atomics.store(done, 0, 1)
  Atomics.notify(done, 0)
}
parentPort?.postMessage(result)
