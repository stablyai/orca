import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { commitGitHubCacheRows } from './github-cache-writer-commit'
import type { GitHubCacheWriterRequest } from './github-cache-writer-protocol'

const port = parentPort
if (port) {
  installWorkerSendLedger('orca-github-cache-writer')
  port.on('message', (request: GitHubCacheWriterRequest) => {
    port.postMessage(commitGitHubCacheRows(request))
  })
}
