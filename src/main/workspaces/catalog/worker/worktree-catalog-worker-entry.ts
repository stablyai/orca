import { parentPort } from 'node:worker_threads'
import {
  createWorktreeHeadIdentityCache,
  readGitCommonHeadIdentities,
  type WorktreeHeadIdentityCache
} from '../../../ipc/worktrees/creation/worktree-head-identity-reader'
import type {
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'
import { handleWorktreeCatalogPollingRequest } from './worktree-catalog-worker-polling'
import { handleWorktreeCatalogProjectionRequest } from './worktree-catalog-worker-projection'

const port = parentPort
if (!port) {
  throw new Error('worktree-catalog-worker-entry must run inside a worker thread')
}
const workerPort = port

const headIdentityCaches = new Map<number, WorktreeHeadIdentityCache>()

function send(message: WorktreeCatalogWorkerResponse): void {
  workerPort.postMessage(message)
}

function handleMessage(request: WorktreeCatalogWorkerRequest): void {
  if (
    handleWorktreeCatalogPollingRequest(request, send) ||
    handleWorktreeCatalogProjectionRequest(request, send)
  ) {
    return
  }
  if (request.type === 'headIdentity:read') {
    let cache = headIdentityCaches.get(request.cacheId)
    if (!cache) {
      cache = createWorktreeHeadIdentityCache()
      headIdentityCaches.set(request.cacheId, cache)
    }
    void readGitCommonHeadIdentities(request.commonDirPath, cache, {
      all: request.scope.all,
      primary: request.scope.primary,
      listing: request.scope.listing,
      entryNames: new Set(request.scope.entryNames)
    })
      .then((result) => {
        send({
          type: 'headIdentity:result',
          reqId: request.reqId,
          identities: result.identities,
          complete: result.complete,
          headlessEntryKeys: [...result.headlessEntryKeys]
        })
      })
      .catch((error) => {
        send({
          type: 'headIdentity:error',
          reqId: request.reqId,
          message: error instanceof Error ? error.message : String(error)
        })
      })
    return
  }
  if (request.type === 'headIdentity:disposeCache') {
    headIdentityCaches.delete(request.cacheId)
  }
}

port.on('message', (message: WorktreeCatalogWorkerRequest) => {
  handleMessage(message)
})
