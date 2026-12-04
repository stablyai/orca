import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import type { WorktreeStatRequest, WorktreeStatResponse } from './worktree-stat-protocol'
import { runWorktreeStatQuery } from './worktree-stat-queries'

installWorkerSendLedger('orca-worktree-stat')

if (!parentPort) {
  throw new Error('Worktree stat worker requires a parent port')
}
const port = parentPort

port.on('message', (request: WorktreeStatRequest) => {
  const send = (response: WorktreeStatResponse): void => port.postMessage(response)
  void runWorktreeStatQuery(request).then(
    (result) => send({ id: request.id, ok: true, result }),
    (error: unknown) =>
      send({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      })
  )
})
