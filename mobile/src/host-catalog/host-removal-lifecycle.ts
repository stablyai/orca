import { forgetHostLiveActivities } from '../live-activities/live-activity-sync'
import { forgetHostInstallation } from '../host-descriptors/direct-pairing-installations'
import type { QueryClient } from '@tanstack/react-query'
import { discardConnectionLogs } from '../diagnostics/connection/persisted-connection-log-store'
import { wipeHostStore } from '../device-store/device-store'
import {
  deleteHostPageCache,
  forgetHostUpdateFailures
} from '../mobile-web-shell/generations/removed-host-shell-cache'
import { forgetHostPageStorage } from '../mobile-web-shell/page-storage/removed-host-page-storage'
import { unregisterPushForRemovedHost } from '../notifications/push-registration'
import { forgetNativeHostQueries } from '../query/native-query-persistence'
import { forgetHostAppVersion } from '../host-descriptors/host-app-version-store'
import { forgetHostDescriptor } from '../host-descriptors/host-descriptor-store'
import { forgetHostPath } from '../transport/connection/host-path-memory'
import { removeHost } from './host-store'
import { forgetKeptBots } from '../bots/hosts/kept-server-bot-listings'
import { forgetBotAvatarClients } from '../bots/avatars/bot-avatar-uploads'
import { forgetHostAgentCliUpdates } from '../host-screen/identity/updates/host-agent-cli-updates'
import { forgetHostOrcaUpdate } from '../host-screen/identity/updates/host-orca-update'
import { forgetManagedServerUpdates } from '../host-screen/identity/updates/host-managed-server-update'
import { hostOrcaUpdateKeyOwnedBy } from '../host-screen/identity/updates/host-orca-update-transport'

export async function removeHostAndCloseClient(
  hostId: string,
  forgetHostClient: (hostId: string) => void,
  queryClient: QueryClient
): Promise<void> {
  // Unregister before removal while the client is authenticated; desktop revocation covers undelivered requests.
  const restorePushRegistration = await unregisterPushForRemovedHost(hostId)
  // Close only after metadata commits so storage failure cannot strand a still-paired host.
  try {
    await removeHost(hostId)
  } catch (error) {
    restorePushRegistration()
    throw error
  }
  await forgetHostLiveActivities(hostId).catch(() => {
    console.warn('[live-activities] Host removed; activity cleanup remains pending')
  })
  forgetHostClient(hostId)
  forgetHostDescriptor(hostId)
  forgetHostInstallation(hostId)
  // Before the wipe, so nothing this world still holds is written back after it.
  forgetNativeHostQueries(queryClient, hostId)
  forgetKeptBots(hostId)
  forgetBotAvatarClients(hostId)
  forgetHostAgentCliUpdates(hostId)
  forgetHostOrcaUpdate(hostId)
  forgetManagedServerUpdates((key) => hostOrcaUpdateKeyOwnedBy(key, hostId), {
    evenIfRunning: true
  })
  // After commit, cache cleanup must not delay/fail removal; later eviction can reclaim failures.
  void forgetHostUpdateFailures(hostId).catch(() => undefined)
  void deleteHostPageCache(hostId).catch(() => undefined)
  void wipeHostStore(hostId).catch(() => undefined)
  void discardConnectionLogs(hostId).catch(() => undefined)
  void forgetHostAppVersion(hostId).catch(() => undefined)
  void forgetHostPath(hostId).catch(() => undefined)
  void forgetHostPageStorage(hostId).catch(() => undefined)
}
