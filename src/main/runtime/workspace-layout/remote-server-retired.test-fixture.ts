import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { RuntimeHostStatusOwner } from '#shared/remote-runtime/host-status/runtime-host-status-owner'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { splitWorkspaceLayoutPort } from '../window-ownership/runtime-split-workspace-layout'
import {
  pruneMissingGroupClaims,
  settledGroupLayouts
} from '../window-ownership/window-group-ownership'
import { WindowOwnershipService } from '../window-ownership/window-ownership'
import { WindowOwnershipState } from '../window-ownership/window-ownership-state'
import type { RemoteServerLayoutManager } from './remote-server-layout-client'

export function attachStatusFeed(layouts: RemoteServerLayoutManager, environmentId: string) {
  let disconnected = false
  layouts.attachTransport({
    isManuallyDisconnected: () => disconnected,
    getInitialStatuses: () => [],
    getStatus: () => null,
    onStatusChanged: () => () => {},
    subscribeLayout: async () => ({ close: () => {} }),
    applyLayout: async () => null
  })
  return (pairingRevision: number, manuallyDisconnected = true): RuntimeHostStatusOwner =>
    new RuntimeHostStatusOwner({
      environmentId,
      pairingRevision,
      request: () => new Promise(() => {}),
      verified: () => true,
      publish: (snapshot) => {
        disconnected = manuallyDisconnected && snapshot.retired === true
        layouts.handleStatus(snapshot)
      }
    })
}

export function claimedTabWindow(
  layouts: RemoteServerLayoutManager,
  hostId: ExecutionHostId,
  workspaceKey: string,
  saved: WorkspaceSessionState
) {
  const ws = workspaceIdentityOf(hostId, workspaceKey)
  const state = new WindowOwnershipState()
  state.claimsByWindow.set('w2', [{ kind: 'group', hostId, workspaceKey, groupId: 'g' }])
  state.appliedGroups.set(ws, new Map([['g', 'w2']]))
  const port = splitWorkspaceLayoutPort({
    ownership: new WindowOwnershipService(),
    remoteLayouts: () => layouts,
    sessionHostOf: () => hostId,
    readPartition: () =>
      loadWorkspaceLayoutWithoutReport(hostId, saved, {
        mintId: (seed) => seed,
        mintLeafId: (seed) => seed
      }),
    resolveWorkspace: () => ws,
    apply: async () => {
      throw new Error('unexpected write')
    }
  })
  state.readWorkspace = port.readWorkspace!
  return () => {
    const settled = settledGroupLayouts(state, port.hasLayoutPartition!)
    return pruneMissingGroupClaims(state.currentWindowClaims(), settled).windows.map(
      (window) => window.windowKey
    )
  }
}
