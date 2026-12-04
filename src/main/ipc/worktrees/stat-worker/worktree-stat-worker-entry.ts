import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { createWorktreeStatDispatcher } from './worktree-stat-dispatcher'
import type { WorktreeStatMessage } from './worktree-stat-protocol'

installWorkerSendLedger('orca-worktree-stat')
if (!parentPort) {
  throw new Error('Worktree stat worker requires a parent port')
}
const port = parentPort
const dispatch = createWorktreeStatDispatcher()
port.on('message', (message: WorktreeStatMessage) => {
  void dispatch(message).then((reply) => {
    if (reply) {
      port.postMessage(reply)
    }
  })
})
