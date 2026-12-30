// The pipeline store worker: pipeline run SQL runs here, off the runtime's thread. One request at a
// time (the client serializes them), each answered by one store call.
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import { errorMessage } from '#shared/errors/error-message'
import { PipelineStore } from './pipeline-store'
import type { PipelineStoreRequest, PipelineStoreResponse } from './pipeline-store-protocol'

installWorkerSendLedger('orca-pipeline-store')

let opened: { path: string; store: PipelineStore } | null = null

function storeFor(path: string): PipelineStore {
  if (opened?.path !== path) {
    closePipelineStore()
    opened = { path, store: PipelineStore.open(path) }
  }
  return opened.store
}

function run(store: PipelineStore, request: PipelineStoreRequest): unknown {
  switch (request.op) {
    case 'createRun':
      return store.createRun(...request.args)
    case 'getRun':
      return store.getRun(...request.args)
    case 'listRuns':
      return store.listRuns(...request.args)
    case 'stages':
      return store.stages(...request.args)
    case 'setStage':
      return store.setStage(...request.args)
    case 'claimStage':
      return store.claimStage(...request.args)
    case 'addAttempts':
      return store.addAttempts(...request.args)
    case 'setStatus':
      return store.setStatus(...request.args)
    case 'activeRunIds':
      return store.activeRunIds()
  }
}

/** Exported for tests, which run it in process behind the same asynchronous boundary. */
export function handlePipelineStoreRequest(request: PipelineStoreRequest): PipelineStoreResponse {
  try {
    return { id: request.id, ok: true, value: run(storeFor(request.path), request) }
  } catch (error) {
    return { id: request.id, ok: false, error: errorMessage(error) }
  }
}

export function closePipelineStore(): void {
  const closing = opened
  opened = null
  try {
    closing?.store.close()
  } catch {
    // The next request opens a new connection.
  }
}

const port = parentPort
if (port) {
  port.on('message', (request: PipelineStoreRequest) => {
    port.postMessage(handlePipelineStoreRequest(request))
  })
  port.on('close', closePipelineStore)
}
