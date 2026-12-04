import { parentPort } from 'node:worker_threads'
import { scanLocalWorkspaceSpaceWorktree } from './workspace-space-local-scan'
import type {
  WorkspaceSpaceScanWorkerRequest,
  WorkspaceSpaceScanWorkerResponse
} from './workspace-space-scan-worker-protocol'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-workspace-space-scan')

if (!parentPort) {
  throw new Error('Workspace space scan worker requires a parent port.')
}
const port = parentPort

async function handleRequest(
  request: WorkspaceSpaceScanWorkerRequest
): Promise<WorkspaceSpaceScanWorkerResponse> {
  if (request.kind === 'measure-reclaimable') {
    const { measureWorkspaceReclaimableSize } = await import('./workspace-space-reclaimable-size')
    const sizeBytes = await measureWorkspaceReclaimableSize(request.path, request.windowsInventory)
    return { id: request.id, ok: true, sizeBytes }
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
  void handleRequest(request).then(
    (response) => port.postMessage(response),
    (error: unknown) => {
      const response: WorkspaceSpaceScanWorkerResponse = {
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
      port.postMessage(response)
    }
  )
})
