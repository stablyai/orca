// Main's side of a split workspace for the runtime: its layout reads, in-write applies, and a sender's share.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import type { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipLayoutPort } from './window-ownership-ports'

export type SplitWorkspaceLayoutDeps = {
  readonly ownership: WindowOwnershipService
  readonly sessionHostOf: (workspaceKey: string) => ExecutionHostId | null
  readonly readPartition: (
    hostId: ExecutionHostId
  ) => { layout: { workspaces: Record<string, WorkspaceLayout> } } | null
  readonly resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity
  readonly apply: (
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'visibility' | 'onApplied'>
  ) => Promise<LayoutApplyReply>
}

/** The layout port's reads and in-write applies, over main's own layout stream. */
export function splitWorkspaceLayoutPort(
  deps: SplitWorkspaceLayoutDeps
): Pick<WindowOwnershipLayoutPort, 'readWorkspace' | 'applyInCommit'> {
  return {
    readWorkspace: (ws) => {
      const workspaceKey = getWorktreeIdFromHostIdentity(ws)
      const hostId = deps.sessionHostOf(workspaceKey)
      return hostId ? deps.readPartition(hostId)?.layout.workspaces[workspaceKey] : undefined
    },
    applyInCommit: (_ws, command, commit, visibility) =>
      deps.apply(command, { onApplied: commit, ...(visibility ? { visibility } : {}) })
  }
}

/**
 * §4: a window that draws part of a split workspace sends commands in its share; phones and the CLI,
 * which have no window, use the workspace owner's share. Other workspaces keep `base` (git-graph hiding).
 */
export function senderVisibility(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined
): LayoutClientVisibility | undefined {
  if (!('workspace' in command)) {
    return base
  }
  const ws = deps.resolveWorkspace(command.workspace)
  if (!deps.ownership.groups.isSplitWorkspace(ws)) {
    return base
  }
  const share = deps.ownership.shareOf(windowKey ?? deps.ownership.ownerOf(ws), ws)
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
