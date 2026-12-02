import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import {
  ClaudeTranscriptChangedError,
  readClaudeActiveBranch,
  type ClaudeActiveBranchJob
} from './journal-claude-active-branch'

installWorkerSendLedger('orca-claude-history-import')

if (!parentPort) {
  throw new Error('Claude history import must run on a worker thread')
}
const port = parentPort
let aborted = false
port.on('message', () => {
  aborted = true
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal-claude-import-worker.ts is the only spawner.
void readClaudeActiveBranch(workerData as ClaudeActiveBranchJob, () => {
  if (aborted) {
    throw new Error('Claude history import was cancelled.')
  }
})
  .then(
    ({ items, ...result }) => {
      // Transferred, not cloned, so main holds one copy of the retained history.
      const bytes = new TextEncoder().encode(JSON.stringify(items))
      port.postMessage({ ok: true, bytes, ...result }, [bytes.buffer])
    },
    (error: unknown) =>
      port.postMessage({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        changed: error instanceof ClaudeTranscriptChangedError
      })
  )
  .finally(() => port.close())
