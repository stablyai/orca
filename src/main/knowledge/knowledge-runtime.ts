import { disposeKnowledgeRemoteCalls } from './knowledge-remote-runtime'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { KnowledgeWorkerClient } from './knowledge-worker-client'

let worker: KnowledgeWorkerClient | undefined
let shutdownAttached = false

export function knowledgeRuntime() {
  if (isHostShuttingDown()) {
    throw new Error('Knowledge is unavailable while Orca shuts down')
  }
  if (!shutdownAttached) {
    getAppEnvironment().onWillQuit(disposeKnowledgeRuntime)
    shutdownAttached = true
  }
  worker ??= new KnowledgeWorkerClient()
  return { worker, registryDirectory: join(getCanonicalUserDataPath(), 'knowledge') }
}

export function disposeKnowledgeRuntime(): void {
  disposeKnowledgeRemoteCalls()
  worker?.dispose()
  worker = undefined
}
