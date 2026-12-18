/** What liveness recovery reaches for one supervised distro (see recoverWslTopod). */
import type { WslTopodConnection } from './wsl-topod-connection-types'
import type { WslTopodConnectionStatus } from './wsl-topod-connection-status'
import { cancellableWait } from './wsl-topod-liveness-monitor'
import type { WslTopodRecoveryContext } from './wsl-topod-liveness-recovery'
import type {
  Supervised,
  WslTopodLivenessDependencies,
  WslTopodTimer
} from './wsl-topod-liveness-state'

export function supervisedRecoveryContext(
  entry: Supervised,
  deps: WslTopodLivenessDependencies,
  supervisor: {
    now: () => number
    schedule: (delayMs: number, task: () => void) => WslTopodTimer
    publish: (status: WslTopodConnectionStatus) => void
    arm: (connection: WslTopodConnection) => Promise<void>
  }
): WslTopodRecoveryContext {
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
    ensure: (options) => deps.manager.ensure(entry.distro, { ...options, requireRunning }),
    collectCensus: deps.collectCensus,
    arm: supervisor.arm,
    readRunning: () => deps.readRunning({ distro: entry.distro })
  }
}
