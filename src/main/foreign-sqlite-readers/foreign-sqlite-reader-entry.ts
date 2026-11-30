import { parentPort } from 'node:worker_threads'
import { handleOpenCodeSqliteRequest } from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch'
import type { OpenCodeSqliteWorkerRequest } from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import {
  isOrcaJournalSqliteRequest,
  type OrcaJournalSqliteRequest,
  type OrcaJournalSqliteResponse
} from '../ai-vault/scanners/orca-journal/orca-journal-sqlite-protocol'
import { handleOrcaJournalSqliteRequest } from '../ai-vault/scanners/orca-journal/session-scanner-orca-journal-sqlite-dispatch'
import { handleForeignSqliteReaderRequest } from './foreign-sqlite-reader-dispatch'
import type {
  ForeignSqliteReaderRequest,
  ForeignSqliteReaderResponse
} from './foreign-sqlite-reader-protocol'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-foreign-sqlite-reader')

// Keep OpenCode dispatch separate because SSH/WSL relays bundle it without the other readers.

if (!parentPort) {
  throw new Error('Foreign SQLite reader worker must run with a parent port.')
}
const port = parentPort

type ReaderRequest =
  | OpenCodeSqliteWorkerRequest
  | ForeignSqliteReaderRequest
  | OrcaJournalSqliteRequest

function isOpenCodeRequest(request: ReaderRequest): request is OpenCodeSqliteWorkerRequest {
  return (
    request.kind === 'list' ||
    request.kind === 'parse' ||
    request.kind === 'capture' ||
    request.kind === 'native-page' ||
    request.kind === 'native-signal' ||
    request.kind === 'hermes-history' ||
    request.kind === 'hermes-exists' ||
    request.kind === 'fork-coverage'
  )
}

function handle(
  request: ReaderRequest
): Promise<ForeignSqliteReaderResponse | OrcaJournalSqliteResponse> {
  if (isOpenCodeRequest(request)) {
    return handleOpenCodeSqliteRequest(request)
  }
  if (isOrcaJournalSqliteRequest(request)) {
    return Promise.resolve(handleOrcaJournalSqliteRequest(request))
  }
  return Promise.resolve(handleForeignSqliteReaderRequest(request))
}

port.on('message', (request: ReaderRequest) => {
  void handle(request).then((response) => {
    try {
      port.postMessage(response)
    } catch {
      // Reply with a serialization failure instead of leaving the client waiting for its timeout.
      port.postMessage({
        id: request.id,
        ok: false,
        error: 'Foreign SQLite reader result could not be serialized.'
      })
    }
  })
})
