import { parentPort } from 'node:worker_threads'
import Database from '../../../../sqlite/sync-database'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { OrchestrationError } from '../../orchestration-error'
import { showCheckpoint, checkpointHistory, saveCheckpoint } from './run-checkpoint'
import type { HandoffRequest, HandoffResponse } from './run-handoff-client'

installWorkerSendLedger('orca-run-handoff')

// A short-lived connection cannot hold a retired database open between commands.
// The generation checked inside each SQL operation fences a takeover while queued.
function execute(request: HandoffRequest): HandoffResponse {
  const { id, path, run } = request
  try {
    const db = new Database(path, {
      readonly: request.op !== 'set',
      fileMustExist: true,
      timeout: 2000
    })
    try {
      if (request.op === 'set') {
        db.pragma('foreign_keys = ON')
        return { id, ok: true, value: saveCheckpoint(db, run, request.input) }
      }
      return {
        id,
        ok: true,
        value: request.op === 'show' ? showCheckpoint(db, run) : checkpointHistory(db, run)
      }
    } finally {
      db.close()
    }
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return { id, ok: false, code: error.code, message: error.message, data: error.data }
    }
    return {
      id,
      ok: false,
      code: 'internal_error',
      message: 'Handoff unavailable. Check the Run and read its latest revision.'
    }
  }
}

const port = parentPort
port?.on('message', (request: HandoffRequest) => port.postMessage(execute(request)))
