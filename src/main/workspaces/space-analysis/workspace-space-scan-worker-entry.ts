import { parentPort } from 'node:worker_threads'
import { scanLocalWorkspaceSpaceWorktree } from './workspace-space-local-scan'
import { measureWorkspaceReclaimableBytes } from './workspace-reclaimable-bytes'
import type {
  WorkspaceSpaceScanWorkerRequest,
  WorkspaceSpaceScanWorkerResponse
} from './workspace-space-scan-worker-protocol'
import {
  installWorkerSendLedger,
  signalHostedUtilityWorkerLoaded
} from '../../worker-threads/worker-send-ledger'
import { errorMessage } from '../../../shared/errors/error-message'

installWorkerSendLedger('orca-workspace-space-scan')

if (!parentPort) {
  throw new Error('Workspace space scan worker requires a parent port.')
}
const port = parentPort

async function scan(
  request: WorkspaceSpaceScanWorkerRequest
): Promise<WorkspaceSpaceScanWorkerResponse> {
  if ('kind' in request) {
    const deadline = performance.now() + request.budgetMs
    const bytes = await measureWorkspaceReclaimableBytes(request.target, deadline)
    return { id: request.id, ok: true, bytes }
  }
  const row = await scanLocalWorkspaceSpaceWorktree(
    request.repo,
    request.worktree,
    request.scannedAt,
    request.duOutput
  )
  return { id: request.id, ok: true, row }
}

port.on('message', (request: WorkspaceSpaceScanWorkerRequest) => {
  void scan(request).then(
    (response) => port.postMessage(response),
    (error: unknown) => {
      const response: WorkspaceSpaceScanWorkerResponse = {
        id: request.id,
        ok: false,
        error: errorMessage(error)
      }
      port.postMessage(response)
    }
  )
})
signalHostedUtilityWorkerLoaded()
