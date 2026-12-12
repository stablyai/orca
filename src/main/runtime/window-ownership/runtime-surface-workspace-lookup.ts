import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedTab
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type { WorkspaceIdentityHostHint } from './workspace-identity-resolution'

export type RuntimeSurfaceWorkspaceIndex = {
  resolveWorkspaceIdentity(
    worktreeId: string,
    hostHint?: ExecutionHostId | WorkspaceIdentityHostHint | null
  ): WorkspaceIdentity
  tabs: ReadonlyMap<string, RuntimeSyncedTab>
  leaves: ReadonlyMap<string, RuntimeLeafRecord>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  mobileSessionTabsByWorktree: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  getHostIds(): readonly ExecutionHostId[]
  readLayoutPartition(hostId: ExecutionHostId): LoadedWorkspaceLayoutRead | null
}

/** Resolve the workspace holding a tab from main's live surface index, falling back to layout partitions. */
export function findRuntimeWorkspaceForTab(
  index: RuntimeSurfaceWorkspaceIndex,
  tabId: string
): WorkspaceIdentity | null {
  const liveTab = index.tabs.get(tabId)
  if (liveTab?.worktreeId) {
    return index.resolveWorkspaceIdentity(liveTab.worktreeId)
  }
  for (const [worktreeId, snapshot] of index.mobileSessionTabsByWorktree) {
    if (
      snapshot.tabs.some(
        (tab) => tab.id === tabId || (tab.type === 'terminal' && tab.parentTabId === tabId)
      )
    ) {
      return index.resolveWorkspaceIdentity(worktreeId)
    }
  }
  for (const hostId of index.getHostIds()) {
    const partition = index.readLayoutPartition(hostId)
    if (!partition) {
      continue
    }
    for (const [worktreeId, workspace] of Object.entries(partition.layout.workspaces)) {
      if (workspace.tabs.some((tab) => tab.id === tabId)) {
        return index.resolveWorkspaceIdentity(worktreeId, hostId)
      }
    }
  }
  return null
}

/** Resolve the workspace holding a PTY from registered PTYs or main's surface index. */
export function findRuntimeWorkspaceForPty(
  index: RuntimeSurfaceWorkspaceIndex,
  ptyId: string
): WorkspaceIdentity | null {
  const pty = index.ptysById.get(ptyId)
  if (pty?.worktreeId) {
    return index.resolveWorkspaceIdentity(pty.worktreeId, { connectionId: pty.connectionId })
  }
  for (const leaf of index.leaves.values()) {
    if (leaf.ptyId === ptyId && leaf.worktreeId) {
      return index.resolveWorkspaceIdentity(leaf.worktreeId)
    }
  }
  for (const hostId of index.getHostIds()) {
    const partition = index.readLayoutPartition(hostId)
    if (!partition) {
      continue
    }
    for (const [worktreeId, workspace] of Object.entries(partition.layout.workspaces)) {
      for (const leaf of Object.values(workspace.leaves ?? {})) {
        if (leaf.ptyId === ptyId) {
          return index.resolveWorkspaceIdentity(worktreeId, hostId)
        }
      }
    }
  }
  return null
}

/** Resolve the workspace holding a browser page from main's layout partitions and session inventory. */
export function findRuntimeWorkspaceForBrowserPage(
  index: RuntimeSurfaceWorkspaceIndex,
  browserPageId: string
): WorkspaceIdentity | null {
  for (const [worktreeId, snapshot] of index.mobileSessionTabsByWorktree) {
    if (
      snapshot.tabs.some(
        (tab) =>
          tab.type === 'browser' &&
          (tab.browserPageId === browserPageId || tab.browserWorkspaceId === browserPageId)
      )
    ) {
      return index.resolveWorkspaceIdentity(worktreeId)
    }
  }
  for (const hostId of index.getHostIds()) {
    const partition = index.readLayoutPartition(hostId)
    if (!partition) {
      continue
    }
    for (const [worktreeId, workspace] of Object.entries(partition.layout.workspaces)) {
      if (
        workspace.browserTabs?.some(
          (tab) => tab.id === browserPageId || tab.pageIds?.includes(browserPageId) === true
        )
      ) {
        return index.resolveWorkspaceIdentity(worktreeId, hostId)
      }
    }
  }
  return null
}

export function defaultWorkspaceSessionHostIds(
  hostIds: readonly ExecutionHostId[] | undefined
): readonly ExecutionHostId[] {
  return hostIds ?? [LOCAL_EXECUTION_HOST_ID]
}
