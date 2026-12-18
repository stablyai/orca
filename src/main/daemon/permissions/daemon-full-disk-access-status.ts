import type { DeveloperPermissionStatus } from '../../../shared/app-lifecycle/permissions/developer-permissions-types'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  getCurrentDaemonAdapter,
  getLegacyDaemonAdapters
} from '../providers/lifecycle/daemon-provider-routing'
import {
  getDaemonProvider,
  getInFlightDaemonProviderInit,
  isDeferredDaemonInitPending
} from '../providers/lifecycle/daemon-provider-state'
import { DegradedDaemonPtyProvider } from '../providers/routing/degraded-daemon-pty-provider'
import { getMacosFullDiskAccessStatus } from '../../macos-permissions/macos-full-disk-access-status'

const TERMINAL_HOST_FDA_PROBE_TIMEOUT_MS = 2_000
const IN_FLIGHT_INIT_WAIT_MS = 500

function collectHostFullDiskAccessProbes(
  provider: NonNullable<ReturnType<typeof getDaemonProvider>>
): Promise<DeveloperPermissionStatus>[] {
  const probes = [getCurrentDaemonAdapter(provider), ...getLegacyDaemonAdapters(provider)].map(
    (adapter) => adapter.getFullDiskAccessStatus()
  )
  if (provider instanceof DegradedDaemonPtyProvider) {
    probes.push(getMacosFullDiskAccessStatus())
  }
  return probes
}

/** Bounds each individual host probe and short-circuits immediately on any denial. */
function resolveBoundedHostFdaProbes(
  probes: readonly Promise<DeveloperPermissionStatus>[],
  timeoutMs: number
): Promise<DeveloperPermissionStatus> {
  if (probes.length === 0) {
    return Promise.resolve('unknown')
  }
  return new Promise<DeveloperPermissionStatus>((resolve) => {
    let remaining = probes.length
    let allGranted = true
    let settled = false
    const finish = (status: DeveloperPermissionStatus): void => {
      if (settled) {
        return
      }
      settled = true
      resolve(status)
    }
    for (const probe of probes) {
      void withTimeout(
        probe.catch((): DeveloperPermissionStatus => 'unknown'),
        timeoutMs,
        'unknown'
      ).then((status) => {
        if (status === 'denied') {
          finish('denied')
          return
        }
        if (status !== 'granted') {
          allGranted = false
        }
        remaining -= 1
        if (remaining === 0) {
          finish(allGranted ? 'granted' : 'unknown')
        }
      })
    }
  })
}

/** Caller gates macOS; all daemon generations must grant access, and any denial wins. Never spawns `topod`. */
export async function getTerminalHostsFullDiskAccessStatus(): Promise<DeveloperPermissionStatus> {
  const provider = getDaemonProvider()
  if (!provider) {
    return 'unknown'
  }
  const statuses = await Promise.all(collectHostFullDiskAccessProbes(provider))
  return statuses.includes('denied')
    ? 'denied'
    : statuses.every((status) => status === 'granted')
      ? 'granted'
      : 'unknown'
}

/**
 * Bounded status read for Settings: omits `terminalHostStatus` while no daemon is running on a
 * deferred idle profile, bounds per-host probes, and short-circuits on denial.
 */
export async function getRunningTerminalHostsFullDiskAccessStatus(): Promise<
  DeveloperPermissionStatus | undefined
> {
  if (!getDaemonProvider()) {
    const inFlight = getInFlightDaemonProviderInit()
    if (inFlight) {
      await withTimeout(inFlight, IN_FLIGHT_INIT_WAIT_MS, undefined)
    }
  }
  const provider = getDaemonProvider()
  if (!provider) {
    return isDeferredDaemonInitPending() ? undefined : 'unknown'
  }
  return resolveBoundedHostFdaProbes(
    collectHostFullDiskAccessProbes(provider),
    TERMINAL_HOST_FDA_PROBE_TIMEOUT_MS
  )
}
