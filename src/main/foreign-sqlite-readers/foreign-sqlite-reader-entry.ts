import { parentPort, workerData } from 'node:worker_threads'
import { errorMessage } from '#shared/errors/error-message'
import { closeCachedAntigravitySummaryDb } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-summaries-db-cache'
import { clearOpenCodeSqliteDiscoveryCache } from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-discovery-cache'
import { handleOpenCodeSqliteRequest } from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch'
import type { OpenCodeSqliteWorkerRequest } from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import {
  isOrcaJournalSqliteRequest,
  type OrcaJournalSqliteRequest,
  type OrcaJournalSqliteResponse
} from '../ai-vault/scanners/orca-journal/orca-journal-sqlite-protocol'
import { clearOrcaJournalDiscoveryCache } from '../ai-vault/scanners/orca-journal/session-scanner-orca-journal-discovery-cache'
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

type ReaderCloseMessage = { type: 'close' }

function parseCancelBuffer(data: unknown): Int32Array | null {
  if (typeof data !== 'object' || data === null || !('cancelBuffer' in data)) {
    return null
  }
  const { cancelBuffer } = data
  if (
    cancelBuffer instanceof SharedArrayBuffer &&
    cancelBuffer.byteLength >= Int32Array.BYTES_PER_ELEMENT
  ) {
    return new Int32Array(cancelBuffer, 0, 1)
  }
  return null
}

function isCloseMessage(
  message: ReaderRequest | ReaderCloseMessage
): message is ReaderCloseMessage {
  return 'type' in message && message.type === 'close'
}

const cancelView = parseCancelBuffer(workerData)
let closing = false
let closed = false
let pending = Promise.resolve()

const isCancelled = (): boolean =>
  closing || (cancelView !== null && Atomics.load(cancelView, 0) !== 0)

function closeWorker(): void {
  if (closed) {
    return
  }
  closing = true
  closed = true
  closeCachedAntigravitySummaryDb()
  clearOpenCodeSqliteDiscoveryCache()
  clearOrcaJournalDiscoveryCache()
  port.close()
}

// A Record so a new OpenCode request kind fails typecheck until it is routed here.
const OPENCODE_REQUEST_KINDS: Record<OpenCodeSqliteWorkerRequest['kind'], true> = {
  list: true,
  parse: true,
  capture: true,
  'conversation-markdown': true,
  'codex-conversation-markdown': true,
  'imported-conversation-markdown': true,
  'native-page': true,
  'native-signal': true,
  'hermes-history': true,
  'hermes-exists': true,
  'fork-coverage': true,
  'stored-session-ids': true,
  'antigravity-summary-workspaces': true,
  'antigravity-summary-workspaces-close': true,
  'antigravity-summary-titles': true
}

function isOpenCodeRequest(request: ReaderRequest): request is OpenCodeSqliteWorkerRequest {
  return Object.hasOwn(OPENCODE_REQUEST_KINDS, request.kind)
}

function handle(
  request: ReaderRequest
): Promise<ForeignSqliteReaderResponse | OrcaJournalSqliteResponse> {
  if (isOpenCodeRequest(request)) {
    return handleOpenCodeSqliteRequest(request)
  }
  if (isOrcaJournalSqliteRequest(request)) {
    return Promise.resolve(handleOrcaJournalSqliteRequest(request, isCancelled))
  }
  return Promise.resolve(handleForeignSqliteReaderRequest(request))
}

port.on('message', (message: ReaderRequest | ReaderCloseMessage) => {
  if (isCloseMessage(message)) {
    closing = true
    void pending.finally(closeWorker)
    return
  }
  if (closing) {
    return
  }
  const request = message
  pending = pending
    .then(async () => {
      if (isCancelled()) {
        return
      }
      const response = await handle(request)
      if (isCancelled()) {
        return
      }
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
    .catch((error: unknown) => {
      if (closing || isCancelled()) {
        return
      }
      try {
        port.postMessage({
          id: request.id,
          ok: false,
          error: errorMessage(error)
        })
      } catch {
        // Ignore post errors if the parent port closed concurrently.
      }
    })
})

port.on('close', () => {
  closing = true
  closeCachedAntigravitySummaryDb()
  clearOpenCodeSqliteDiscoveryCache()
  clearOrcaJournalDiscoveryCache()
})
