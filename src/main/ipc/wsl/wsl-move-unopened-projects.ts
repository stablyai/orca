import type { Store } from '../../persistence/loading-store/store'
import { readWslDistroRegistrations } from '../../wsl/discovery/wsl-distro-registry-id'
import { wslMoveAutoMovesBridgeProjectsFor } from '../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { mayHaveLocalWslMoveWork } from './wsl-move-local-work'
import { noteWslMoveProjectOpened } from './wsl-move-orchestrator-start'

/** At startup: nothing else checks a distro whose projects no window shows. Never starts a distro. */
export async function checkUnopenedWslProjects(store: Store, userDataPath: string): Promise<void> {
  if (!wslMoveAutoMovesBridgeProjectsFor(store)) {
    return
  }
  for (const { distro } of (await readWslDistroRegistrations()) ?? []) {
    if (await mayHaveLocalWslMoveWork(store, userDataPath, distro)) {
      noteWslMoveProjectOpened(distro, false)
    }
  }
}
