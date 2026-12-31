/** What liveness does once orcad exited or its distro restarted, the distro still running. */
import type { WslOrcadConnectionStatus } from '../connection/wsl-orcad-connection-status'
import { revives } from './wsl-orcad-liveness-evidence'
import { wslConnectFailureStatus } from '../connection/wsl-orcad-connection-errors'
import { wasWslDistroMayHaveStoppedSince } from '../../discovery/wsl-background-distro-gate'
import {
  disarmSupervised,
  forgetExitsWithDistro,
  retireStoppedSupervised,
  type Supervised,
  type WslOrcadLivenessDependencies
} from './wsl-orcad-liveness-state'

/**
 * A bridge opened before the distro's last stop, whose port then refused in a new incarnation, may
 * have started that incarnation: the user stopped the distro, so only the user reconnects.
 */
function mayHaveRestartedStoppedDistro(entry: Supervised): boolean {
  return (
    entry.refusedBridgeOpenedAt !== null &&
    wasWslDistroMayHaveStoppedSince(entry.distro, entry.refusedBridgeOpenedAt)
  )
}

/**
 * Relaunches only for visible work, never after an idle stop, and never past a lasting launch
 * refusal: that would refuse again, so its text stays up. A restarted distro may try once more.
 */
export async function settleSupervisedExit(
  entry: Supervised,
  restarted: boolean,
  deps: Pick<
    WslOrcadLivenessDependencies,
    'manager' | 'wasIdleStopped' | 'hasUserVisibleWork' | 'deferUntilRunning'
  >,
  publish: (status: WslOrcadConnectionStatus) => void,
  recover: () => Promise<void>
): Promise<void> {
  // Without orcad's identity (the stop can kill its read) a restarted distro looks like an exited orcad.
  const mayHaveRestarted = restarted || entry.expected.orcad === null
  if (mayHaveRestarted && mayHaveRestartedStoppedDistro(entry)) {
    return retireStoppedSupervised(entry, deps, publish, null)
  }
  disarmSupervised(entry)
  if (restarted) {
    entry.launchRefusal = null
    forgetExitsWithDistro(entry)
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
