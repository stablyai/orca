import { statSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { errorMessage } from '#shared/errors/error-message'
import Database from '../../../../sqlite/sync-database'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import {
  ORCHESTRATION_DB_OPTIMIZE_PRAGMAS_SQL,
  ORCHESTRATION_DB_SESSION_PRAGMAS_SQL
} from '../orchestration-db-pragmas'
import {
  prepareOrchestrationSchema,
  readOrchestrationSchemaFingerprint
} from '../schema/prepare-orchestration-schema'
import type { OrchestrationSchemaPrepResponse } from './orchestration-schema-prep-protocol'

installWorkerSendLedger('orca-orchestration-schema-prep')

/** Exported for tests, which run it in process behind the same worker protocol. */
export function prepareOrchestrationSchemaInWorker(
  filename: string
): OrchestrationSchemaPrepResponse {
  if (!filename || filename === ':memory:') {
    return { type: 'skipped' }
  }
  try {
    const info = statSync(filename)
    // A missing or empty file is newly created; main creates it on its own connection.
    if (!info.isFile() || info.size === 0) {
      return { type: 'skipped' }
    }
  } catch {
    return { type: 'skipped' }
  }
  let db: Database.Database | undefined
  try {
    db = new Database(filename, { timeout: 5000, fileMustExist: true })
    db.exec(ORCHESTRATION_DB_SESSION_PRAGMAS_SQL)
    prepareOrchestrationSchema(db)
    // Run after the schema work so main's connect sees the same settled schema version.
    db.exec(ORCHESTRATION_DB_OPTIMIZE_PRAGMAS_SQL)
    return { type: 'prepared', fingerprint: readOrchestrationSchemaFingerprint(db) }
  } catch (error) {
    return { type: 'failed', message: errorMessage(error) }
  } finally {
    try {
      db?.close()
    } catch {
      // The connection is gone; its close failure must not hide the preparation outcome.
    }
  }
}

const port = parentPort
if (port) {
  const filename =
    typeof workerData === 'object' &&
    workerData !== null &&
    'filename' in workerData &&
    typeof workerData.filename === 'string'
      ? workerData.filename
      : ''
  port.postMessage(prepareOrchestrationSchemaInWorker(filename))
  port.close()
}
