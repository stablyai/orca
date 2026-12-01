import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { createCodexRolloutHistoryReferences } from './codex-rollout-history-references'
import type {
  CodexRolloutReferencesRequest,
  CodexRolloutReferencesResponse,
  CodexRolloutReferencesWorkerData
} from './codex-rollout-history-references-protocol'

installWorkerSendLedger('orca-codex-rollout-references')

if (!parentPort) {
  throw new Error('Codex rollout references worker must run with a parent port.')
}
const port = parentPort
const data: Partial<CodexRolloutReferencesWorkerData> | null = workerData
const cachePath = data?.cachePath
if (typeof cachePath !== 'string') {
  throw new Error('Codex rollout references worker needs its cache path.')
}
const controller = new AbortController()
const references = createCodexRolloutHistoryReferences(cachePath, controller.signal)

async function run(request: Exclude<CodexRolloutReferencesRequest, { op: 'abort' }>) {
  switch (request.op) {
    case 'scan':
      return references.scan(request.homes)
    case 'isReferenced':
      return references.isReferenced(request.rolloutId)
    case 'hasAttachedChild':
      return references.hasAttachedChild(request.threadId)
    case 'isParentSafeToDelete':
      return references.isParentSafeToDelete
        ? references.isParentSafeToDelete(request.homes, request.targetFilePath)
        : true
    case 'noteUnlinked':
      await references.noteUnlinked?.(request.dirPath)
      return undefined
    case 'forget':
      return references.forget(request.rolloutId, request.threadId)
    case 'save':
      await references.save()
      return undefined
  }
}

let queue = Promise.resolve()
port.on('message', (request: CodexRolloutReferencesRequest) => {
  if (request.op === 'abort') {
    controller.abort()
    return
  }
  queue = queue.then(async () => {
    let response: CodexRolloutReferencesResponse
    try {
      response = { id: request.id, ok: true, value: await run(request) }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      response = { id: request.id, ok: false, name: failure.name, message: failure.message }
    }
    port.postMessage(response)
  })
})
