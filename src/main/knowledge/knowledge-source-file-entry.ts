import { parentPort } from 'node:worker_threads'
import { once } from 'node:events'
import { knowledgeSourceRequestSchema } from '../../shared/knowledge/knowledge-source-file'
import { streamKnowledgeWorkspaceSource } from './knowledge-source-file-stream'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-knowledge-source')
parentPort?.once('message', async (request) => {
  const port = parentPort!
  try {
    const source = knowledgeSourceRequestSchema.parse(request.source)
    if (!(request.revocation instanceof SharedArrayBuffer) || request.revocation.byteLength !== 4) {
      throw new Error('Knowledge source authority is missing')
    }
    const flag = new Int32Array(request.revocation)
    const assertCurrent = () => {
      if (Atomics.load(flag, 0) !== 0) {
        throw new Error('Knowledge source attachment authority was revoked')
      }
    }
    for await (const frame of streamKnowledgeWorkspaceSource(source, assertCurrent)) {
      const acknowledgement = once(port, 'message')
      port.postMessage(frame)
      const [next] = await acknowledgement
      if (next !== 'next') {
        throw new Error('Knowledge source stream was not acknowledged')
      }
      assertCurrent()
    }
    assertCurrent()
    port.postMessage({ type: 'done' })
  } catch (error) {
    port.postMessage({
      type: 'error',
      message: (error instanceof Error ? error.message : String(error)).slice(0, 4096)
    })
  } finally {
    port.close()
  }
})
