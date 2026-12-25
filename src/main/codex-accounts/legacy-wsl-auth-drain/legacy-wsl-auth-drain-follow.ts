import type { SlowWslStartWaiter, WslSlowStartWait } from '../../wsl/execution/wsl-slow-start-wait'

/** Without `slowStartWaiter`, a caller gets a slow WSL start as a failure after the normal limit. */
export type DrainStartOptions = {
  throwOnFailure?: boolean
  slowStartWaiter?: SlowWslStartWaiter
}

/**
 * wsl.exe failed before the guest ran the inspect, so its crash recovery never started. Recovery is
 * idempotent and reruns on the next drain; until then a launch may use the destination's older auth.
 */
export class LegacyWslAuthInspectUnavailableError extends Error {}

/** Joins a drain, its own or one already running. */
export function followDrain(
  { task, wait }: { task: Promise<void>; wait: WslSlowStartWait },
  { throwOnFailure, slowStartWaiter }: DrainStartOptions
): Promise<void> {
  const tooSlow = () => new Error('Legacy WSL auth drain inspect failed (timeout)')
  return wait.join(task, slowStartWaiter, 5_000, tooSlow).catch((error) => {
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
