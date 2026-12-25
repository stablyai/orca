import type { SlowWslStartWaiter, WslSlowStartWait } from '../../wsl/execution/wsl-slow-start-wait'
import { refuseOlderLaunchLogin, type LoginRead } from './slow-start-launch-login'

/** Without `slowStartWaiter`, a caller gets a slow WSL start as a failure after the normal limit. */
export type DrainStartOptions = {
  throwOnFailure?: boolean
  slowStartWaiter?: SlowWslStartWaiter
  /** The guest path of the Codex home the launch would use now. */
  launchHome?: () => string | undefined
}

/**
 * wsl.exe failed before the guest ran the inspect, so its crash recovery never started. Recovery is
 * idempotent and reruns on the next drain; until then a launch may use the destination's older auth.
 */
export class LegacyWslAuthInspectUnavailableError extends Error {}

const slowLoginChecks = new WeakMap<WslSlowStartWait, (launchHome?: string) => void>()

/** After a slow inspect found a login: hold every launch on this drain to it. */
export function checkSlowLaunches(
  wait: WslSlowStartWait,
  oldLogin: string,
  updatedHome: string | undefined,
  reads: readonly LoginRead[]
): void {
  slowLoginChecks.set(wait, (launchHome) =>
    refuseOlderLaunchLogin({ oldLogin, launchHome, updatedHome, reads })
  )
}

/** Joins a drain, its own or one already running. */
export function followDrain(
  { task, wait }: { task: Promise<void>; wait: WslSlowStartWait },
  { throwOnFailure, slowStartWaiter, launchHome }: DrainStartOptions
): Promise<void> {
  const tooSlow = () => new Error('Legacy WSL auth drain inspect failed (timeout)')
  const drained = wait.join(task, slowStartWaiter, 5_000, tooSlow).then(() => {
    // Per launch: the account can be switched while the drain runs.
    if (launchHome) {
      slowLoginChecks.get(wait)?.(launchHome())
    }
  })
  return drained.catch((error) => {
    if (!throwOnFailure) {
      console.warn('[codex-wsl-auth-drain] Failed to drain legacy runtime auth:', error)
      return
    }
    if (!(error instanceof LegacyWslAuthInspectUnavailableError)) {
      throw error
    }
    console.warn('[codex-wsl-auth-drain] Legacy runtime auth drain deferred:', error.message)
  })
}
