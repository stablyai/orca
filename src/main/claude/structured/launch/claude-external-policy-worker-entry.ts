import { parentPort, workerData } from 'node:worker_threads'
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-external-policy')
if (!parentPort || typeof workerData?.cwd !== 'string') {
  throw new Error('Claude policy worker requires a parent port and working directory')
}
const port = parentPort
void resolveSettings({ cwd: workerData.cwd, settingSources: [] }).then((settings) =>
  port.postMessage(settings)
)
