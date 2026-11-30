// The orchestration reader thread: read-only queries over the orchestration database, off the runtime's
// thread. One request at a time (the client serializes them); each read's snapshot begins when it
// arrives, so it sees every commit main finished before sending it.
import { parentPort } from 'node:worker_threads'
import Database from '../../../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { readConnectorWorkerCandidates } from '../connector-workers/connector-worker-candidates'
import { readBotItemMailUids } from '../messages/bot-item-mail-payload-read'
import { readWorkerTerminalListPage } from '../worker-terminal/worker-terminal-list-page-read'
import { readWorkerReportWaitRows } from '../worker-terminal/worker-report-wait-rows-read'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type {
  OrchestrationReaderRequest,
  OrchestrationReaderResponse
} from './orchestration-reader-protocol'

installWorkerSendLedger('orca-orchestration-reader')

// Main's own lock wait; a longer one is the client's timeout to report.
const BUSY_TIMEOUT_MS = 5000
// Best-effort attribution lookups have a 50 ms caller budget; never hold SQLite or quit teardown for 5 s.
const ATTRIBUTION_BUSY_TIMEOUT_MS = 50
// Active reader cache (16 MiB) reduces random page faults against checkpoint fsyncs; released on idle by idleShrink.
const ACTIVE_READER_CACHE_SIZE_KIB = -16384

let opened: { path: string; busyTimeoutMs: number; connection: OrchestrationDbConnection } | null =
  null
const idleShrink = new SqliteIdleShrinkTimer()

function connectionFor(path: string, busyTimeoutMs: number): OrchestrationDbConnection {
  if (opened?.path !== path) {
    closeOrchestrationReader()
    const db = new Database(path, { readonly: true, fileMustExist: true, timeout: busyTimeoutMs })
    db.pragma(`cache_size = ${ACTIVE_READER_CACHE_SIZE_KIB}`)
    opened = { path, busyTimeoutMs, connection: { db } }
  } else if (opened.busyTimeoutMs !== busyTimeoutMs) {
    opened.connection.db.pragma(`busy_timeout = ${busyTimeoutMs}`)
    opened.busyTimeoutMs = busyTimeoutMs
  }
  return opened.connection
}

/** Exported for tests, which run it in process behind the same asynchronous boundary. */
export function handleOrchestrationRead(
  request: OrchestrationReaderRequest
): OrchestrationReaderResponse {
  try {
    const busyTimeoutMs =
      request.read === 'botItemMailUids' ? ATTRIBUTION_BUSY_TIMEOUT_MS : BUSY_TIMEOUT_MS
    const connection = connectionFor(request.path, busyTimeoutMs)
    // One snapshot per read, so its queries agree; it ends before the answer leaves.
    connection.db.exec('BEGIN')
    try {
      return { id: request.id, ok: true, value: runRead(connection, request) }
    } finally {
      connection.db.exec('COMMIT')
    }
  } catch (error) {
    // A connection left inside a transaction would refuse every later read; the next one reopens it.
    closeOrchestrationReader()
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function runRead(
  connection: OrchestrationDbConnection,
  request: OrchestrationReaderRequest
): unknown {
  switch (request.read) {
    case 'connectorWorkerCandidates':
      return readConnectorWorkerCandidates(connection, request.args.sessionIds, request.args.now)
    case 'workerTerminalListPage':
      return readWorkerTerminalListPage(connection, request.args)
    case 'botItemMailUids':
      return readBotItemMailUids(connection, request.args.messageIds)
    case 'workerReportWaitRows':
      return readWorkerReportWaitRows(connection, request.args.runId)
  }
}

export function closeOrchestrationReader(): void {
  idleShrink.clear()
  const closing = opened
  opened = null
  try {
    closing?.connection.db.close()
  } catch {
    // A connection that cannot close is dropped all the same; the next read opens a new one.
  }
}

const port = parentPort
if (port) {
  port.on('message', (request: OrchestrationReaderRequest) => {
    idleShrink.clear()
    port.postMessage(handleOrchestrationRead(request))
    idleShrink.schedule(() => opened?.connection.db ?? null)
  })
  port.on('close', closeOrchestrationReader)
}
