/** When a launch connect that did not settle its host tries again (#49559, #78581). */
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import { deferUntilWslDistroRunning } from '../discovery/wsl-background-distro-gate'
import type { WslHostLaunchPort } from './wsl-host-launch-connect'

/** Waits between tries after a failed launch connect; the last one repeats. */
const RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000]

export type LaunchDeferral = {
  /** Tries again once a read confirms the distro running. */
  untilRunning: (record: WslHostDeploymentRecord) => void
  /** Tries again after a backoff: the distro runs, but the connect failed. */
  retryLater: (record: WslHostDeploymentRecord) => void
}

/** Waits for a running read or a backoff; cancelled once the host reaches Ready any other way, or is removed. */
export function launchDeferrals(
  port: WslHostLaunchPort,
  attempt: (environmentId: string, deferral: LaunchDeferral, retry: boolean) => Promise<void>
): LaunchDeferral {
  const cancels = new Map<string, () => void>()
  const failures = new Map<string, number>()
  const backingOff = new Set<string>()
  let unsubscribe: (() => void) | null = null
  const settle = (environmentId: string): void => {
    cancels.get(environmentId)?.()
    cancels.delete(environmentId)
    backingOff.delete(environmentId)
    if (cancels.size === 0) {
      unsubscribe?.()
      unsubscribe = null
    }
  }
  const hold = (
    environmentId: string,
    wait: (run: () => Promise<void>) => (() => void) | void
  ): void => {
    unsubscribe ??= port.onStatusesChanged(() => {
      // Deleting the visited entry mid-iteration is safe for a Map.
      for (const id of cancels.keys()) {
        const state = port.status(id)?.state
        // A connect the user started owns the host now: a retry must not replace what it reports.
        if (state === 'ready' || (state === 'connecting' && backingOff.has(id))) {
          settle(id)
        }
      }
      // Removed: its record is gone. No status alone isn't removal; an unreadable launch publishes none.
      if ([...cancels.keys()].some((id) => !port.status(id))) {
        void port
          .records()
          .then((records) => {
            for (const id of cancels.keys()) {
              if (!records.some((record) => record.environmentId === id)) {
                settle(id)
              }
            }
          })
          .catch(() => {})
      }
    })
    cancels.get(environmentId)?.()
    backingOff.delete(environmentId)
    const cancel = wait(() => {
      const retry = failures.has(environmentId)
      settle(environmentId)
      return attempt(environmentId, deferral, retry)
    })
    cancels.set(environmentId, cancel ?? (() => {}))
  }
  const deferral: LaunchDeferral = {
    untilRunning: ({ distro, environmentId }) => {
      const deferUntilRunning = port.deps.deferUntilRunning ?? deferUntilWslDistroRunning
      hold(environmentId, (run) =>
        deferUntilRunning(distro, `wsl-host-launch:${environmentId}`, run)
      )
    },
    retryLater: (record) => {
      const { environmentId } = record
      const failed = failures.get(environmentId) ?? 0
      failures.set(environmentId, failed + 1)
      hold(environmentId, (run) => {
        const delay = RETRY_DELAYS_MS[Math.min(failed, RETRY_DELAYS_MS.length - 1)]
        const timer = setTimeout(() => {
          // Stopped since: keep that status up, so its panes keep offering Start.
          if (port.status(environmentId)?.state === 'distro-stopped') {
            deferral.untilRunning(record)
            return
          }
          void run().catch(() => {})
        }, delay)
        timer.unref?.()
        backingOff.add(environmentId)
        return () => clearTimeout(timer)
      })
    }
  }
  return deferral
}
