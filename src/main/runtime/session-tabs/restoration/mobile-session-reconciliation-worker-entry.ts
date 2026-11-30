import { parentPort } from 'node:worker_threads'
import { installFatalSignalListenerGuard } from '../../../crash-reporting/fatal-signal-listener-guard'
import { reconcileMobileSessionBatch } from './mobile-session-reconciliation-batch'
import type {
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
} from './mobile-session-reconciliation-worker-protocol'

installFatalSignalListenerGuard()

const port = parentPort
if (!port) {
  throw new Error('mobile-session-reconciliation-worker-entry must run inside a worker thread')
}

port.on('message', (request: MobileSessionReconciliationWorkerRequest) => {
  try {
    const result = reconcileMobileSessionBatch(request.batch)
    const response: MobileSessionReconciliationWorkerResponse = {
      id: request.id,
      ok: true,
      result
    }
    port.postMessage(response)
  } catch (error) {
    const response: MobileSessionReconciliationWorkerResponse = {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
    port.postMessage(response)
  }
})
