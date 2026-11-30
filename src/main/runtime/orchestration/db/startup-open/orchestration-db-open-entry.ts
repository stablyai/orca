// One-shot thread: runs the whole database open (pragmas, schema, migrations, backfills) on its own
// connection, so main's later open of the same file finds the schema current. The connection stays open
// until main's is: closing the last one deletes the WAL files, and recreating them is the slow part of an open.
import { existsSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { OrchestrationDb } from '../orchestration-db'
import {
  OPEN_STATE,
  type OrchestrationDbOpenData,
  type OrchestrationDbOpenResult
} from './orchestration-db-open-protocol'

installWorkerSendLedger('orca-orchestration-db-open')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the starter always passes this shape.
const { path, state } = workerData as OrchestrationDbOpenData
const startedAt = performance.now()
let result: OrchestrationDbOpenResult
let finalState: number = OPEN_STATE.THREAD_FAILED
let opened: OrchestrationDb | null = null
// A synchronous first use on main that came first opens it there instead; never both.
if (
  Atomics.compareExchange(state, 0, OPEN_STATE.NOT_STARTED, OPEN_STATE.THREAD_OPENING) !==
  OPEN_STATE.NOT_STARTED
) {
  result = { ok: false, skipped: true }
} else {
  try {
    // No file yet: a first launch creates it on first use, as before.
    if (existsSync(path)) {
      opened = new OrchestrationDb(path)
    }
    result = { ok: true, ms: Math.round(performance.now() - startedAt) }
    finalState = OPEN_STATE.THREAD_DONE
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    // Before the reply: a main thread blocked in waitSync cannot read messages.
    Atomics.store(state, 0, finalState)
    Atomics.notify(state, 0)
  }
}
parentPort?.postMessage(result)
const connection = opened
if (connection) {
  // Any message is the release.
  parentPort?.once('message', () => {
    connection.close()
    parentPort?.close()
  })
}
