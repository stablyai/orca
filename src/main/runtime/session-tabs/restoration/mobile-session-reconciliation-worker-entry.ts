import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { reconcileMobileSessionBatch } from './mobile-session-reconciliation-core'
import type {
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
} from './mobile-session-reconciliation-worker-protocol'

installWorkerSendLedger('orca-mobile-session-reconcile')

if (!parentPort) {
  throw new Error('Mobile session reconciliation worker requires a parent port.')
}
const port = parentPort

port.on('message', (request: MobileSessionReconciliationWorkerRequest) => {
  try {
    const result = reconcileMobileSessionBatch(request.input)
    const response: MobileSessionReconciliationWorkerResponse = {
      id: request.id,
      ok: true,
      result
    }
    port.postMessage(response)
  } catch (error: unknown) {
    const response: MobileSessionReconciliationWorkerResponse = {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
    port.postMessage(response)
  }
})
