import { parentPort, workerData } from 'node:worker_threads'
import { runClaudeProfileJob, type ClaudeProfileWorkerJob } from './claude-profile-setup-job'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-profile-setup')

if (!parentPort) {
  throw new Error('Claude account setup must run on a worker thread')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runClaudeProfileSetupInWorker is the only spawner and passes a ClaudeProfileWorkerJob.
const job = workerData as ClaudeProfileWorkerJob

void runClaudeProfileJob(job)
  .then(
    (report) => port.postMessage({ ok: true, report }),
    (error: unknown) => port.postMessage({ ok: false, error: String(error) })
  )
  .finally(() => port.close())
