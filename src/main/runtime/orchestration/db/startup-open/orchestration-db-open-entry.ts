// One-shot thread: runs the whole database open (pragmas, schema, migrations, backfills) on its own
// connection, so main's later open of the same file finds the schema current. The connection stays open
// until main's is: closing the last one deletes the WAL files, and recreating them is the slow part of an open.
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
const { path } = workerData as OrchestrationDbOpenData
const startedAt = performance.now()
let result: OrchestrationDbOpenResult
let opened: OrchestrationDb | null = null
try {
  // No file yet: a first launch creates it on first use, as before.
  const existed = existsSync(path)
  if (existed) {
    opened = new OrchestrationDb(path)
  }
  result = { ok: true, ms: Math.round(performance.now() - startedAt), existed }
} catch (error) {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  result = {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(code ? { code } : {})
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
