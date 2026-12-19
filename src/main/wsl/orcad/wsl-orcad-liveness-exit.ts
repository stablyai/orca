/** What liveness does once orcad exited or its distro restarted, the distro still running. */
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import { revives } from './wsl-orcad-liveness-evidence'
import { wslConnectFailureStatus } from './wsl-orcad-connection-errors'
import {
  disarmSupervised,
  type Supervised,
  type WslOrcadLivenessDependencies
} from './wsl-orcad-liveness-state'

/**
 * Relaunches only for visible work, never after an idle stop, and never past a lasting launch
 * refusal: that would refuse again, so its text stays up. A restarted distro may try once more.
 */
export async function settleSupervisedExit(
  entry: Supervised,
  restarted: boolean,
  deps: Pick<WslOrcadLivenessDependencies, 'manager' | 'wasIdleStopped' | 'hasUserVisibleWork'>,
  publish: (status: WslOrcadConnectionStatus) => void,
  recover: () => Promise<void>
): Promise<void> {
  disarmSupervised(entry)
  if (restarted) {
    entry.launchRefusal = null
  }
  const refusal = entry.launchRefusal
  if (refusal) {
    publish(wslConnectFailureStatus(refusal))
    return deps.manager.retireListener(entry.distro)
  }
  const generation = entry.generation
  const visible = await revives(deps, entry.distro)
  if (entry.generation !== generation) {
    return
  }
  if (!visible) {
    // Relaunch without visible demand would defeat managed orcad idle exit.
    publish({ state: 'idle', terminals: 'unverifiable' })
    return deps.manager.retireListener(entry.distro)
  }
  return recover()
}
