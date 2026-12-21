// Record existing relayed session.tabs.subscribeAll frames for display-only layout snapshots; never request another server stream.

import type {
  RemoteLayoutSnapshot,
  RemoteLayoutSnapshotWorkspace
} from '../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type RemoteLayoutSnapshotStore = {
  getRemoteLayoutSnapshot?(environmentId: string): RemoteLayoutSnapshot | undefined
  getRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined
  setRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string,
    workspace: RemoteLayoutSnapshotWorkspace | null,
    save: 'now' | 'later'
  ): void
  setRemoteLayoutSnapshot(
    environmentId: string,
    snapshot: RemoteLayoutSnapshot | null,
    save: 'now' | 'later'
  ): void
}

type SessionTabsFrame =
  | { type: 'snapshots'; snapshots: RuntimeMobileSessionTabsResult[] }
  | (RuntimeMobileSessionTabsResult & { type: 'updated'; removed?: true })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Validate identity; other fields retain the server-published contract.
function isSessionTabsResult(value: unknown): value is RuntimeMobileSessionTabsResult {
  return isRecord(value) && typeof value.worktree === 'string' && Array.isArray(value.tabs)
}

function isSessionTabsFrame(value: unknown): value is SessionTabsFrame {
  if (!isRecord(value)) {
    return false
  }
  return value.type === 'snapshots'
    ? Array.isArray(value.snapshots) && value.snapshots.every(isSessionTabsResult)
    : value.type === 'updated' && isSessionTabsResult(value)
}

function displayed({
  navigationIntent: _command,
  retiredTerminalSurfaces: _proofs,
  ...workspace
}: RuntimeMobileSessionTabsResult): RemoteLayoutSnapshotWorkspace {
  return workspace
}

// Persist topology immediately; frequently changing titles/status can wait.
function structure(workspace: RemoteLayoutSnapshotWorkspace | undefined): string {
  return JSON.stringify([
    workspace?.tabs.map((tab) => tab.id),
    workspace?.tabGroups?.map((group) => [group.id, group.tabOrder]),
    workspace?.tabGroupLayout
  ])
}

function snapshotStructure(snapshot: RemoteLayoutSnapshot | undefined): string {
  if (!snapshot) {
    return ''
  }
  return JSON.stringify(
    Object.entries(snapshot.workspaces).map(([worktreeId, workspace]) => [
      worktreeId,
      workspace.tabs.map((tab) => tab.id),
      workspace.tabGroups?.map((group) => [group.id, group.tabOrder]),
      workspace.tabGroupLayout
    ])
  )
}

function sameJson(a: unknown, b: unknown): boolean {
  return a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b)
}

export function recordRemoteLayoutFrame(
  store: RemoteLayoutSnapshotStore,
  environmentId: string,
  method: string,
  response: RuntimeRpcResponse<unknown>
): void {
  if (method !== 'session.tabs.subscribeAll' || !response.ok) {
    return
  }
  const frame = response.result
  if (!isSessionTabsFrame(frame)) {
    return
  }
  if (frame.type === 'snapshots') {
    // A census replaces the whole entry: a worktree missing from it is gone.
    const workspaces = Object.fromEntries(
      frame.snapshots.map((snapshot) => [snapshot.worktree, displayed(snapshot)])
    )
    const next: RemoteLayoutSnapshot = { workspaces }
    const previous = store.getRemoteLayoutSnapshot?.(environmentId)
    if (sameJson(previous, next)) {
      return
    }
    store.setRemoteLayoutSnapshot(
      environmentId,
      next,
      previous !== undefined && snapshotStructure(previous) === snapshotStructure(next)
        ? 'later'
        : 'now'
    )
    return
  }
  const { type: _type, removed, ...result } = frame
  const previous = store.getRemoteLayoutSnapshotWorkspace(environmentId, frame.worktree)
  if (removed) {
    if (previous === undefined) {
      return
    }
    store.setRemoteLayoutSnapshotWorkspace(environmentId, frame.worktree, null, 'now')
    return
  }
  const workspace = displayed(result)
  if (sameJson(previous, workspace)) {
    return
  }
  store.setRemoteLayoutSnapshotWorkspace(
    environmentId,
    frame.worktree,
    workspace,
    structure(previous) === structure(workspace) ? 'later' : 'now'
  )
}

export function forgetRemoteLayoutSnapshot(
  store: RemoteLayoutSnapshotStore,
  environmentId: string
): void {
  store.setRemoteLayoutSnapshot(environmentId, null, 'now')
}
