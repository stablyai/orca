import type { SshPortForwardManager } from '../port-forwarding/ssh-port-forward'
import type {
  DetectedPort,
  EnrichedDetectedPort,
  SshConnectionState,
  SshManagedServerStatus
} from '#shared/remote-runtime/ssh/ssh-types'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { isOwnedSshTargetId } from '#shared/execution-host/execution-host'
import {
  enrichSshDetectedPorts,
  enrichSshForwardEntries,
  getWorktreeIdsForConnection
} from '../../ports/ssh-advertised-url-enrichment'
import { isRuntimeOwnedSshTarget } from '../targets/ssh-target-runtime-ownership'
import { knownSshHostPlatform } from '../remote-host/ssh-host-platform-memo'
import { getSshProviderAuthority } from '../connection/authority/ssh-provider-authority'
import {
  clearSshHostServerStatus,
  getSshHostServerStatus
} from '../host-server/ssh-host-server-status'
import { isOrcadDeltaMoveRunning } from '../../managed-server/migration/cutover/orcad-delta-moves-running'
import { getSshTargetRegistryStore } from '../targets/ssh-target-registry'
import {
  connectionManager,
  currentRuntime,
  persistedStore,
  portForwardManager
} from './ssh-application-context'
import { sshDesktopHost } from './ssh-desktop-host'
import { requestDesktopBrowserBridgeReconcile } from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import { listUnrestoredPortForwards } from '../port-forwarding/ssh-port-forward-unrestored'

export function broadcastSshState(targetId: string, state: SshConnectionState): void {
  // The bridge serves claimed hosts, including owned ones whose state stays internal below.
  requestDesktopBrowserBridgeReconcile()
  const target = getSshTargetRegistryStore()?.getTarget(targetId)
  // Internal targets must not leak transport state into clients' persisted reconnect hints.
  if (isOwnedSshTargetId(targetId) || (target && isRuntimeOwnedSshTarget(target))) {
    currentRuntime?.parts.catalog.invalidateSshWorktreeScanCache(targetId)
    return
  }
  const enrichedState = withSshRemotePlatform(targetId, state)
  sshDesktopHost().publish('ssh:state-changed', { targetId, state: enrichedState })
  // Paired clients lack local SSH IPC; publish runtime events to clear stale reconnect overlays.
  currentRuntime?.parts.recovery.notifySshStateChanged(targetId, enrichedState)
}

function withSshRemotePlatform(targetId: string, state: SshConnectionState): SshConnectionState {
  const remotePlatform = knownSshHostPlatform(targetId)?.os
  const authority = getSshProviderAuthority(targetId)
  const managedServer = state.managedServer ?? getSshHostServerStatus(targetId)
  const fence = getSshTargetRegistryStore()?.getTarget(targetId)?.orcadFence
  return {
    ...state,
    targetId,
    providerEpoch: authority.providerEpoch,
    connectionGeneration: authority.connectionGeneration,
    ...(remotePlatform ? { remotePlatform } : {}),
    ...(managedServer ? { managedServer: withUnshownMovedEdits(managedServer) } : {}),
    ...(fence && (fence.sourceChangedAt || isOrcadDeltaMoveRunning(targetId))
      ? { unmovedProjectsServerId: fence.environmentId }
      : {})
  }
}

/** Read when published: a reload of the window shows the edits too. */
function withUnshownMovedEdits(status: SshManagedServerStatus): SshManagedServerStatus {
  return status.kind === 'managed' &&
    currentRuntime?.parts.layout.remoteServerLayouts.partitions.overlay.moved.isUnreadBy(
      status.environmentId,
      MAIN_WINDOW_KEY
    )
    ? { ...status, unsavedEditsAfterRestart: true }
    : status
}

/** Unlinking clears managed status and republishes to invalidate cached worktree scans without reconnecting. */
export function clearPublishedManagedServer(targetId: string): void {
  clearSshHostServerStatus(targetId)
  const state = connectionManager?.getState(targetId)
  if (state) {
    broadcastSshState(targetId, state)
  }
}

export function getPublicSshState(targetId: string): SshConnectionState | undefined {
  const state = connectionManager!.getState(targetId)
  return state ? withSshRemotePlatform(targetId, state) : undefined
}

/** Settings, CLI and paired-client removals all publish this so the renderer drops the target's live state once. */
export function broadcastSshTargetRemoved(targetId: string): void {
  sshDesktopHost().publish('ssh:target-removed', { targetId })
}

export function broadcastPortForwards(targetId: string): void {
  // Enrichment walks every worktree; skip it when no window would receive it.
  if (!portForwardManager || !sshDesktopHost().hasDocument()) {
    return
  }
  sshDesktopHost().publish('ssh:port-forwards-changed', {
    targetId,
    forwards: listForwardsEnriched(targetId),
    unrestored: listUnrestoredPortForwards(targetId)
  })
}

function listForwardsEnriched(targetId: string): ReturnType<SshPortForwardManager['listForwards']> {
  const raw = portForwardManager?.listForwards(targetId) ?? []
  if (!persistedStore) {
    return raw
  }
  return enrichSshForwardEntries(raw, getWorktreeIdsForConnection(persistedStore, targetId))
}

export function enrichDetected(
  targetId: string,
  ports: DetectedPort[],
  options?: Parameters<typeof enrichSshDetectedPorts>[3]
): EnrichedDetectedPort[] {
  if (!persistedStore) {
    return ports
  }
  return enrichSshDetectedPorts(
    ports,
    getWorktreeIdsForConnection(persistedStore, targetId),
    undefined,
    options
  )
}
