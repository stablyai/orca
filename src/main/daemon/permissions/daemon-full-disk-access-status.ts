import type { DeveloperPermissionStatus } from '../../../shared/app-lifecycle/permissions/developer-permissions-types'
import {
  getCurrentDaemonAdapter,
  getLegacyDaemonAdapters
} from '../providers/lifecycle/daemon-provider-routing'
import {
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  isDeferredDaemonInitPending
} from '../providers/lifecycle/daemon-provider-state'
import { DegradedDaemonPtyProvider } from '../providers/routing/degraded-daemon-pty-provider'
import { getMacosFullDiskAccessStatus } from '../../macos-permissions/macos-full-disk-access-status'

/** Caller gates macOS; all daemon generations must grant access, and any denial wins. */
export async function getTerminalHostsFullDiskAccessStatus(): Promise<DeveloperPermissionStatus> {
  let provider = getDaemonProvider()
  if (!provider && isDeferredDaemonInitPending()) {
    provider = await ensureDaemonPtyProviderInitialized()
  }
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
