import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import type { WorktreeStatRequest, WorktreeStatResponse } from './worktree-stat-protocol'
import { runWorktreeStatQuery } from './worktree-stat-queries'

installWorkerSendLedger('orca-worktree-stat')

if (!parentPort) {
  throw new Error('Worktree stat worker requires a parent port')
}
const port = parentPort
const inFlight = new Set<string>()

function statScope(request: WorktreeStatRequest): string {
  switch (request.type) {
    case 'directory':
      return `directory:${request.path}`
    case 'folder-markers':
      return request.type
    case 'git-common':
    case 'git-primary':
      return `${request.type}:${request.includePrimary}:${request.commonDirPath}`
  }
}

port.on('message', (request: WorktreeStatRequest) => {
  const send = (response: WorktreeStatResponse): void => port.postMessage(response)
  const scope = statScope(request)
  // A timed-out mount may still have a native stat pending. Retries must not pile up behind it.
  if (inFlight.has(scope) || inFlight.size >= 16) {
    send({ id: request.id, ok: false, error: 'Worktree stat worker already has pending reads' })
    return
  }
  inFlight.add(scope)
  void runWorktreeStatQuery(request)
    .finally(() => inFlight.delete(scope))
    .then(
      (result) => send({ id: request.id, ok: true, result }),
      (error: unknown) =>
        send({
          id: request.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        })
    )
})
