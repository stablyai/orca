import type { DirectSshAuthority } from '../../../shared/remote-runtime/ssh/ssh-types'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { clearSshHostServerStatus } from '../../ssh/host-server/ssh-host-server-status'
import { isSshConnectionSolelyOwnedBy } from '../../ssh/connection/ssh-connection-attribution'
import { forgetSshHostPlatform } from '../../ssh/remote-host/ssh-host-platform-memo'
import { forgetTargetCommandDecoder } from '../../ssh/remote-exec/remote-command-decoder-memory'
import { forgetOrcadTunnelTransport } from '../../managed-server/lifecycle/orcad-tunnel-transport-memo'
import {
  connectInFlight,
  fenceRunningConnectAttempt,
  invalidateConnectAttempt,
  isCurrentConnectAttempt
} from './ssh-connect-attempt-registry'
import { connectionManager, persistedStore, portForwardManager } from './ssh-ipc-context'
import { broadcastSshTargetRemoved } from './ssh-renderer-broadcast'
import { sshDesktopHost } from '../../ssh/application/ssh-desktop-host'
import { clearHostSettingOverride } from '../../../shared/execution-host/host-setting-overrides'
import { toSshExecutionHostId } from '../../../shared/execution-host/execution-host'
import { runTargetLifecycle } from '../../ssh/targets/ssh-target-lifecycle-queue'
import { forgetPortForwardRestoreState } from './ssh-managed-port-forward-restore'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  forgetLegacyRelayTarget,
  stopLegacyRelayBridge
} from '../../ssh/legacy-relay/bridge/legacy-relay-bridge-loaded'

export async function disconnectRegisteredSshTarget(targetId: string): Promise<void> {
  invalidateConnectAttempt(targetId)
  clearSshHostServerStatus(targetId)
  await runTargetLifecycle(targetId, () => teardownSshTargetTransport(targetId))
}

export async function removeRegisteredSshTarget(
  targetId: string,
  prepare?: () => Promise<undefined | (() => string[])>
): Promise<string[]> {
  const store = getSshTargetRegistryStore()
  if (!store) {
    return []
  }
  // A prepare step shares this lifecycle turn with the delete, so it must run before connect cancellation.
  if (!prepare) {
    invalidateConnectAttempt(targetId)
    clearSshHostServerStatus(targetId)
  }
  const failedIds = await runTargetLifecycle(targetId, async () => {
    const remainingProjects = prepare && (await prepare())
    if (prepare) {
      const pending = remainingProjects?.()
      if (pending?.length) {
        return pending
      }
      invalidateConnectAttempt(targetId)
      clearSshHostServerStatus(targetId)
    }
    try {
      await teardownSshTargetTransport(targetId)
    } catch (err) {
      // Failed disconnect must not leave removed targets and their leases registered.
      console.warn(`[ssh] Failed to disconnect removed target ${targetId}: ${errorMessage(err)}`)
    }
    // Another window may have added a project while the transport closed.
    const added = remainingProjects?.()
    if (added?.length) {
      return added
    }
    persistedStore?.parts.sshLeases.removeSshRemotePtyLeases(targetId)
    forgetLegacyRelayTarget(targetId)
    store.removeTarget(targetId)
    forgetRemovedSshTargetMemos(targetId)
    // Target removal also retires its scoped browser cookie storage.
    try {
      await sshDesktopHost().clearTargetBrowserStorage(targetId)
    } catch (error) {
      console.warn(
        `[ssh] Failed to clear browser partitions for removed target ${targetId}: ${errorMessage(error)}`
      )
    }
    return []
  })
  if (failedIds.length > 0) {
    return failedIds
  }
  // Every removal (Settings, CLI, paired client, a recipe VM's cleanup) ends here: the window
  // drops the target's live state, and its rename must not outlive it.
  broadcastSshTargetRemoved(targetId)
  dropRemovedSshTargetDisplayLabel(targetId)
  return []
}

function forgetRemovedSshTargetMemos(targetId: string): void {
  forgetSshHostPlatform(targetId)
  forgetOrcadTunnelTransport(targetId)
  forgetTargetCommandDecoder(targetId)
}

function dropRemovedSshTargetDisplayLabel(targetId: string): void {
  if (!persistedStore) {
    return
  }
  const settings = persistedStore.getSettings()
  const current = settings.hostSettingOverrides
  const next = clearHostSettingOverride(settings, toSshExecutionHostId(targetId), 'displayLabel')
  if (current && next !== current) {
    persistedStore.updateSettings({ hostSettingOverrides: next }, { notifyListeners: true })
  }
}

export async function teardownSshTargetTransport(targetId: string): Promise<void> {
  // COMPAT(legacy-relay-bridge): hangs up only this client; the relays keep their terminals.
  stopLegacyRelayBridge(targetId)
  forgetPortForwardRestoreState(targetId)
  // Release listeners before reconnect; independent system-SSH tunnels also retain ports after session disconnect.
  const [forwards, managedTunnels, disconnect] = await Promise.allSettled([
    portForwardManager?.removeAllForwards(targetId),
    // Import lazily: SSH-only callers may lack the app paths resolved by managed tunnels.
    import('../../managed-server/lifecycle/orcad-managed-tunnel').then((tunnels) =>
      tunnels.closeOrcadManagedTunnelsForTarget(targetId)
    ),
    (async () => connectionManager?.disconnect(targetId))()
  ])
  if (forwards.status === 'rejected') {
    throw forwards.reason
  }
  if (managedTunnels.status === 'rejected') {
    throw managedTunnels.reason
  }
  if (disconnect.status === 'rejected') {
    throw disconnect.reason
  }
}

/** Caller holds the target lifecycle; the unlink already committed, so a failed hang-up only warns. */
export async function releaseUnlinkedHostTransport(targetId: string): Promise<void> {
  // A connect already past the lifecycle would republish the removed server; queued ones run after.
  if (connectInFlight.has(targetId)) {
    fenceRunningConnectAttempt(targetId)
  }
  clearSshHostServerStatus(targetId)
  try {
    await teardownSshTargetTransport(targetId)
  } catch (err) {
    console.warn(`[ssh] Failed to disconnect unlinked host ${targetId}: ${errorMessage(err)}`)
  }
}

/** Close decision-created transports only while no completed or pending successor can adopt them. */
export async function abandonDecisionTransport(
  targetId: string,
  owner: symbol,
  authority: DirectSshAuthority
): Promise<void> {
  const opened = connectionManager!.getConnection(targetId)
  const newer = connectInFlight.get(targetId)
  // Pending successors may reuse the transport before adopting it; the current attempt cannot have a newer owner.
  if (
    !opened ||
    !isSshConnectionSolelyOwnedBy(opened, owner) ||
    (newer &&
      isCurrentConnectAttempt(targetId, newer.authority) &&
      !isCurrentConnectAttempt(targetId, authority))
  ) {
    return
  }
  stopLegacyRelayBridge(targetId)
  try {
    await connectionManager!.disconnectConnection(targetId, opened)
  } catch (error) {
    // Preserve the cancellation error over a secondary teardown failure.
    console.warn(
      `[ssh] Failed to close the transport a cancelled decision opened for ${targetId}: ${errorMessage(error)}`
    )
  }
}
