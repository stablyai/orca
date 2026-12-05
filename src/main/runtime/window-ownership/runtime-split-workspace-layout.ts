// Main's side of a split workspace for the runtime: its layout reads, in-write applies, and a sender's share.

import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import type { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipLayoutPort } from './window-ownership-ports'

export type SplitWorkspaceLayoutDeps = {
  readonly ownership: WindowOwnershipService
  readonly sessionHostOf: (workspaceKey: string) => WorkspaceSessionPartitionId | null
  readonly readPartition: (hostId: WorkspaceSessionPartitionId) => LoadedWorkspaceLayoutRead | null
  readonly resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity
  readonly apply: (
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'visibility' | 'onApplied'>
  ) => Promise<LayoutApplyReply>
}

/** The layout port's reads and in-write applies, over main's own layout stream. */
export function splitWorkspaceLayoutPort(
  deps: SplitWorkspaceLayoutDeps
): Pick<
  WindowOwnershipLayoutPort,
  'readWorkspace' | 'hasLayoutPartition' | 'activeTabOfGroup' | 'tabLabel' | 'applyInCommit'
> {
  const partitionOf = (ws: WorkspaceIdentity) => {
    const hostId = deps.sessionHostOf(getWorktreeIdFromHostIdentity(ws))
    return hostId ? deps.readPartition(hostId) : null
  }
  return {
    readWorkspace: (ws) => partitionOf(ws)?.layout.workspaces[getWorktreeIdFromHostIdentity(ws)],
    hasLayoutPartition: (ws) => partitionOf(ws) != null,
    activeTabOfGroup: (ws, groupId) =>
      partitionOf(ws)?.desktopView.groups[getWorktreeIdFromHostIdentity(ws)]?.[groupId]
        ?.activeTabId,
    tabLabel: (ws, tabId) => {
      const workspaceKey = getWorktreeIdFromHostIdentity(ws)
      const partition = partitionOf(ws)
      const tab = partition?.layout.workspaces[workspaceKey]?.tabs.find(
        (entry) => entry.id === tabId
      )
      return (
        tab?.customTitle?.trim() ||
        partition?.facts.tabLabels[workspaceKey]?.[tabId]?.trim() ||
        null
      )
    },
    applyInCommit: (_ws, command, commit, visibility) =>
      deps.apply(command, { onApplied: commit, ...(visibility ? { visibility } : {}) })
  }
}

/**
 * §4: a window that draws part of a split workspace sends commands in its share. Phones and the CLI,
 * which have no window, see the whole workspace and may name any group (S6/S7 still route their moves).
 * Other workspaces keep `base` (git-graph hiding).
 */
export function senderVisibility(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined
): LayoutClientVisibility | undefined {
  if (!('workspace' in command) || windowKey === undefined) {
    return base
  }
  const ws = deps.resolveWorkspace(command.workspace)
  if (!deps.ownership.groups.isSplitWorkspace(ws)) {
    return base
  }
  const share = deps.ownership.shareOf(windowKey, ws)
  const layout = splitWorkspaceLayoutPort(deps).readWorkspace?.(ws)
  if (share.kind === 'all' || !layout) {
    return base
  }
  const shown = layoutGroupsVisibility(layout, share.kind === 'groups' ? share.groupIds : new Set())
  return base ? { ...shown, tab: (tab) => shown.tab(tab) && base.tab(tab) } : shown
}

/** `layout.apply` for a window or client: its share, S6 transfers and S7 claim joins (§4, §5). */
export function applyClientLayoutCommand(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined
): Promise<LayoutApplyReply> {
  const visibility = senderVisibility(deps, command, windowKey, base)
  const routed =
    command.type === 'renameTabs'
      ? null
      : deps.ownership.groups.routeLayoutCommand(command, visibility)
  return routed ?? deps.apply(command, visibility ? { visibility } : undefined)
}
