/** What liveness recovery reaches for one supervised distro (see recoverWslOrcad). */
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from '../connection/wsl-orcad-connection-status'
import { cancellableWait } from './wsl-orcad-liveness-monitor'
import type { WslOrcadRecoveryContext } from './wsl-orcad-liveness-recovery'
import {
  noteSupervisedLaunchRefusal,
  type Supervised,
  type WslOrcadLivenessDependencies,
  type WslOrcadTimer
} from './wsl-orcad-liveness-state'

export function supervisedRecoveryContext(
  entry: Supervised,
  deps: WslOrcadLivenessDependencies,
  supervisor: {
    now: () => number
    schedule: (delayMs: number, task: () => void) => WslOrcadTimer
    publish: (status: WslOrcadConnectionStatus) => void
    arm: (connection: WslOrcadConnection) => Promise<void>
  }
): WslOrcadRecoveryContext {
  const generation = entry.generation
  // Recovery is never a user act: its reconnect re-checks the distro runs right before spawning.
  const { requireRunning } = deps
  return {
    distro: entry.distro,
    backoff: entry.backoff,
    now: supervisor.now,
    current: () => entry.generation === generation,
    wait: (delayMs) => cancellableWait(entry, supervisor.schedule, delayMs),
    publish: supervisor.publish,
    ensure: (options) =>
      deps.manager.ensure(entry.distro, { ...options, requireRunning }).catch((error: unknown) => {
        noteSupervisedLaunchRefusal(entry, error, generation)
        throw error
      }),
    collectCensus: deps.collectCensus,
    arm: supervisor.arm,
    readRunning: () => deps.readRunning({ distro: entry.distro })
  }
}
