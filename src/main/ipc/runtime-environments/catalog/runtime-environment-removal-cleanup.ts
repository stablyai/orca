import { desktopChatCreationHistory } from '../../../runtime/client/navigation/desktop-chat-creation-history'
import { revokeRemoteFilePreviewGrants } from '../../../media/preview-grant-registry'
import { clearBrowserRoutePartitionStorageForEnvironment } from '../../../browser/routing/partitions/browser-route-partition-storage-runtime'
import { retireBrowserRoutePartitionStorageForEnvironment } from '../../../browser/routing/partitions/browser-route-partition-storage-retirement'
import { clearRuntimeEnvironmentCapabilityEvidence } from '../connections/runtime-environment-capability-evidence'
import { clearRuntimeEnvironmentManualDisconnect } from '../connectivity/runtime-environment-manual-disconnect'
import { forgetPairedPortForwards } from '../../../ports/paired-forwards/paired-port-forwards'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { clearHostOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import {
  forgetRemoteLayoutSnapshot,
  type RemoteLayoutSnapshotStore
} from '../../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import type { HostRepoCatalogSnapshotStore } from '../../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import type { Store } from '../../../persistence/loading-store/store'

export type RemovedServerStore = RemoteLayoutSnapshotStore &
  Pick<HostRepoCatalogSnapshotStore, 'setHostRepoCatalogSnapshot'> &
  Pick<Store, 'getSettings' | 'updateSettings'> & {
    removeWorkspaceSessionHost: (hostId: ExecutionHostId) => void
  }

/** Retires a removed server's client-side state; resolves once its transport is invalidated. */
export function retireRemovedRuntimeEnvironment(
  environmentId: string,
  invalidateTransport: (environmentId: string) => Promise<void> | void,
  store: RemovedServerStore,
  userDataPath?: string
): Promise<void> {
  if (userDataPath) {
    void desktopChatCreationHistory(userDataPath).removeEnvironment(environmentId)
  }
  clearRuntimeEnvironmentCapabilityEvidence(environmentId)
  revokeRemoteFilePreviewGrants(environmentId)
  // Its forwards stop listening here before its pairing credential goes away, and never come back.
  void forgetPairedPortForwards(environmentId)
  // Retained session partitions make listings advertise the removed server as a known host.
  store.removeWorkspaceSessionHost(toRuntimeExecutionHostId(environmentId))
  forgetRemoteLayoutSnapshot(store, environmentId)
  store.setHostRepoCatalogSnapshot(environmentId, null)
  clearRuntimeEnvironmentManualDisconnect(environmentId)
  // A reused environment id must not inherit the removed host's color or monogram.
  clearRuntimeEnvironmentHostOverrides(store, environmentId)
  const retiring = Promise.resolve(invalidateTransport(environmentId))
  // Explicit removal retires browser storage after client hosts release their live partitions.
  void retireBrowserRoutePartitionStorageForEnvironment({
    environmentId,
    whenClientHostClosed: retiring,
    clearStorage: clearBrowserRoutePartitionStorageForEnvironment,
    onError: (error) => {
      console.warn('[runtime-environments] browser partition storage clear failed:', error)
    }
  }).catch((error) => {
    console.warn('[runtime-environments] browser partition storage clear failed:', error)
  })
  return retiring
}

function clearRuntimeEnvironmentHostOverrides(
  store: RemovedServerStore,
  environmentId: string
): void {
  const settings = store.getSettings()
  const current = settings.hostSettingOverrides
  const next = clearHostOverrides(settings, toRuntimeExecutionHostId(environmentId))
  if (current && next !== current) {
    store.updateSettings({ hostSettingOverrides: next }, { notifyListeners: true })
  }
}
