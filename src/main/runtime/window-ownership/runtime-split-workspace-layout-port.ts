// Ownership layout port over main's local layout stream and pure-client paired remote caches.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import type { RemoteSplitWorkspaceLayouts } from '../workspace-layout/remote-server-layout-client'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import { buildWorkspaceTabOverview } from './window-hidden-tabs-overview'
import type { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipLayoutPort } from './window-ownership-ports'

export type SplitWorkspaceLayoutRun = Pick<
  LayoutCommandRunOptions,
  'visibility' | 'onApplied' | 'durable'
> & {
  readonly workspaceHostId?: ExecutionHostId
}

export type SplitWorkspaceLayoutDeps = {
  readonly ownership: WindowOwnershipService
  readonly sessionHostOf: (workspaceKey: string) => WorkspaceSessionPartitionId | null
  readonly readPartition: (hostId: WorkspaceSessionPartitionId) => LoadedWorkspaceLayoutRead | null
  readonly remoteLayouts?: () => RemoteSplitWorkspaceLayouts | null
  readonly resolveWorkspace: (workspaceKey: string, hostHint?: ExecutionHostId) => WorkspaceIdentity
  readonly apply: (
    command: WindowLayoutCommand,
    run?: SplitWorkspaceLayoutRun
  ) => Promise<LayoutApplyReply>
}

/** The layout port's reads and in-write applies, over main's own layout stream. */
export function splitWorkspaceLayoutPort(
  deps: SplitWorkspaceLayoutDeps
): Pick<
  WindowOwnershipLayoutPort,
  | 'readWorkspace'
  | 'hasLayoutPartition'
  | 'activeTabOfGroup'
  | 'tabLabel'
  | 'readWorkspaceTabOverview'
  | 'applyInCommit'
> {
  const partitionOf = (ws: WorkspaceIdentity) => {
    const hostId = deps.sessionHostOf(getWorktreeIdFromHostIdentity(ws))
    return hostId ? deps.readPartition(hostId) : null
  }
  const pureRemoteOf = (ws: WorkspaceIdentity): RemoteSplitWorkspaceLayouts | null => {
    const remote = deps.remoteLayouts?.() ?? null
    const hostId = remote ? getExecutionHostIdFromWorktreeHostIdentity(ws) : null
    // COMPAT(paired-legacy-mirror): servers without layout.remoteClient.v1 fall through to runtime:* partitions on disk.
    return remote && hostId && remote.isPureClientHost(hostId) ? remote : null
  }
  return {
    readWorkspace: (ws) => {
      const r = pureRemoteOf(ws)
      return r
        ? r.readWorkspace(ws)
        : partitionOf(ws)?.layout.workspaces[getWorktreeIdFromHostIdentity(ws)]
    },
    hasLayoutPartition: (ws) => {
      const r = pureRemoteOf(ws)
      return r ? r.hasLayoutPartition(ws) : partitionOf(ws) != null
    },
    activeTabOfGroup: (ws, groupId) =>
      pureRemoteOf(ws)
        ? undefined
        : partitionOf(ws)?.desktopView.groups[getWorktreeIdFromHostIdentity(ws)]?.[groupId]
            ?.activeTabId,
    tabLabel: (ws, tabId) => {
      const r = pureRemoteOf(ws)
      if (r) {
        return r.tabLabel(ws, tabId)
      }
      const key = getWorktreeIdFromHostIdentity(ws)
      const p = partitionOf(ws)
      const tab = p?.layout.workspaces[key]?.tabs.find((entry) => entry.id === tabId)
      return tab?.customTitle?.trim() || p?.facts.tabLabels[key]?.[tabId]?.trim() || null
    },
    readWorkspaceTabOverview: (ws, opts) =>
      pureRemoteOf(ws)?.readWorkspaceTabOverview(ws) ??
      buildWorkspaceTabOverview(ws, partitionOf(ws), opts),
    // Paired servers do not know desktop window shares; desktop main enforces group ownership via commit().
    applyInCommit: (ws, command, commit, visibility) => {
      const r = pureRemoteOf(ws)
      return r
        ? r.applyInCommit(ws, command, commit)
        : deps.apply(command, { onApplied: commit, ...(visibility ? { visibility } : {}) })
    }
  }
}
