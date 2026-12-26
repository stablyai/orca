import { desktopChatCreationHistory } from '../../../runtime/client/navigation/desktop-chat-creation-history'
import { revokeRemoteFilePreviewGrants } from '../../../media/preview-grant-registry'
import { loadBrowserHub } from '../../../browser/hub/browser-hub-loader'
import { retireBrowserRoutePartitionStorageForEnvironment } from '../../../browser/routing/partitions/browser-route-partition-storage-retirement'
import {
  notifyRuntimeEnvironmentRemoved,
  runAfterRuntimeEnvironmentRemoval
} from './runtime-environment-removal-hooks'
import { clearRuntimeEnvironmentCapabilityEvidence } from '../connections/runtime-environment-capability-evidence'
import { clearRuntimeEnvironmentManualDisconnect } from '../connectivity/runtime-environment-manual-disconnect'
import {
  forgetPairedPortForwards,
  pairedPortForwardEnvironmentIds
} from '../../../ports/paired-forwards/paired-port-forwards'
import { isRelayedThroughAny } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { closeRelayedWslHostConnection } from '../relayed-wsl/relayed-wsl-host-connection'
import { forgetRelayedWslHostIdleMarks } from '../relayed-wsl/relayed-wsl-host-idle-marks'
import { forgetRelayedWslHostRuntimeIds } from '../relayed-wsl/relayed-wsl-host-runtime-ids'
import { forgetSavedPartitionLayout } from '../../../runtime/terminal/surface/saved-partition-layout-cache'
import {
  forgetRemoteLayoutSnapshot,
  type RemoteLayoutSnapshotStore
} from '../../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import type { HostRepoCatalogSnapshotStore } from '../../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'

export type RemovedServerStore = {
  parts: {
    remoteLayoutSnapshots: RemoteLayoutSnapshotStore
    hostRepoCatalogSnapshots: Pick<HostRepoCatalogSnapshotStore, 'setHostRepoCatalogSnapshot'>
    sessions: { removeWorkspaceSessionHost: (hostId: ExecutionHostId) => void }
  }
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
  // The one place every removal path passes once the store no longer holds the server.
  void runAfterRuntimeEnvironmentRemoval(environmentId)
  clearRuntimeEnvironmentCapabilityEvidence(environmentId)
  notifyRuntimeEnvironmentRemoved(environmentId)
  revokeRemoteFilePreviewGrants(environmentId)
  // Its forwards stop listening here before its pairing credential goes away, and never come back;
  // so do those of its own WSL hosts, which reach this computer only through it.
  void forgetPairedPortForwards(environmentId)
  const machine = new Set([environmentId])
  for (const id of pairedPortForwardEnvironmentIds()) {
    if (isRelayedThroughAny(id, machine)) {
      void forgetPairedPortForwards(id)
    }
  }
  // Its WSL hosts' socket closes, and nothing it last said of them is kept for a later pairing.
  closeRelayedWslHostConnection(environmentId)
  forgetRelayedWslHostIdleMarks(environmentId)
  forgetRelayedWslHostRuntimeIds(environmentId)
  // Retained session partitions make listings advertise the removed server as a known host.
  const removedHostId = toRuntimeExecutionHostId(environmentId)
  store.parts.sessions.removeWorkspaceSessionHost(removedHostId)

  forgetSavedPartitionLayout(store, removedHostId)

  forgetRemoteLayoutSnapshot(store.parts.remoteLayoutSnapshots, environmentId)
  store.parts.hostRepoCatalogSnapshots.setHostRepoCatalogSnapshot(environmentId, null)
  clearRuntimeEnvironmentManualDisconnect(environmentId)
  const retiring = Promise.resolve(invalidateTransport(environmentId))
  // Explicit removal retires browser storage after client hosts release their live partitions.
  void retireBrowserRoutePartitionStorageForEnvironment({
    environmentId,
    whenClientHostClosed: retiring,
    clearStorage: async (id) => {
      // Route sessions live in the browser hub; load it so their storage is cleared, not skipped.
      await loadBrowserHub()
      const { clearBrowserRoutePartitionStorageForEnvironment } =
        await import('../../../browser/routing/partitions/browser-route-partition-storage-runtime')
      return clearBrowserRoutePartitionStorageForEnvironment(id)
    },
    onError: (error) => {
      console.warn('[runtime-environments] browser partition storage clear failed:', error)
    }
  }).catch((error) => {
    console.warn('[runtime-environments] browser partition storage clear failed:', error)
  })
  return retiring
}
