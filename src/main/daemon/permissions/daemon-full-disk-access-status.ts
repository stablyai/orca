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

/** Caller gates macOS; all daemon generations must grant access, and any denial wins. Never spawns `orcad`. */
export async function getTerminalHostsFullDiskAccessStatus(): Promise<DeveloperPermissionStatus> {
  const provider = getDaemonProvider()
  if (!provider) {
    return 'unknown'
  }
  const probes = [getCurrentDaemonAdapter(provider), ...getLegacyDaemonAdapters(provider)].map(
    (adapter) => adapter.getFullDiskAccessStatus()
  )
  if (provider instanceof DegradedDaemonPtyProvider) {
    probes.push(getMacosFullDiskAccessStatus())
  }
  const statuses = await Promise.all(probes)
  return statuses.includes('denied')
    ? 'denied'
    : statuses.every((status) => status === 'granted')
      ? 'granted'
      : 'unknown'
}

/**
 * Bounded status read for Settings: omits `terminalHostStatus` while no daemon is running on a
 * deferred idle profile so Developer Permissions never cold-starts `orcad` or stalls camera/mic.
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
  if (!getDaemonProvider()) {
    return isDeferredDaemonInitPending() ? undefined : 'unknown'
  }
  return withTimeout(
    getTerminalHostsFullDiskAccessStatus(),
    TERMINAL_HOST_FDA_PROBE_TIMEOUT_MS,
    'unknown'
  )
}
