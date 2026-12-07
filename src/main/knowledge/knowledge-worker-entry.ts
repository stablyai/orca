import { parentPort } from 'node:worker_threads'
import type {
  KnowledgeWorkerRequest,
  KnowledgeWorkerResponse
} from '../../shared/knowledge/knowledge-worker-protocol'
import { KnowledgeWorkerService } from './knowledge-worker-service'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-knowledge')
const service = new KnowledgeWorkerService()
let lane = Promise.resolve()

parentPort?.on('message', (request: KnowledgeWorkerRequest) => {
  lane = lane.then(async () => {
    let response: KnowledgeWorkerResponse
    try {
      response = { id: request.id, ok: true, value: await service.handle(request) }
    } catch (error) {
      response = {
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
    parentPort?.postMessage(response)
  })
})

process.once('exit', () => service.close())
