import { parentPort, workerData } from 'node:worker_threads'
import type { ClaudePolicyWorkerResult } from './claude-external-policy-read'
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-external-policy')
if (!parentPort || typeof workerData?.cwd !== 'string') {
  throw new Error('Claude policy worker requires a parent port and working directory')
}
const port = parentPort
const send = (result: ClaudePolicyWorkerResult): void => port.postMessage(result)
void resolveSettings({ cwd: workerData.cwd, settingSources: [] }).then(
  (settings) => send({ settings }),
  () => send({ error: 'Claude managed policy could not be verified' })
)
