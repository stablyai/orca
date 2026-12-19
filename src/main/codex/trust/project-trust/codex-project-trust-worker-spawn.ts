import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { WorkerRequestTransport } from '../../../worker-threads/worker-thread-transport'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'

const WORKER_ENTRY_FILENAME = 'codex-project-trust-worker-entry.js'

export function spawnCodexProjectTrustWorker(): WorkerRequestTransport {
  // A missing entry fails the spawned worker, which the queue reports as unavailable.
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    {
      name: 'orca-codex-project-trust',
      workerData: codexProjectTrustWorkerData()
    }
  )
}

export function codexProjectTrustWorkerData(): {
  resourcesPath: string | undefined
  userDataPath: string | undefined
} {
  return {
    // Hook commands on Windows resolve a bundled binary from main's resources folder.
    resourcesPath: 'resourcesPath' in process ? process.resourcesPath : undefined,
    // Its hook pass must recognize credential gateway Codex homes, which live under userData.
    userDataPath: hasAppEnvironment() ? getAppEnvironment().getPath('userData') : undefined
  }
}
