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
import { buildWorkspaceTabOverview } from './window-hidden-tabs-overview'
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
    readWorkspaceTabOverview: (ws) => buildWorkspaceTabOverview(ws, partitionOf(ws)),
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

const OPENS: ReadonlySet<WindowLayoutCommand['type']> = new Set([
  'createTerminalTab',
  'openEditorTab',
  'openSimulatorTab',
  'openBrowserTab',
  'openAgentSessionTab',
  'openRoomTab'
])

/**
 * §4: an open that names no group, from a sender with no window (CLI, agents, phones), lands in the
 * workspace owner's groups, not in a tab window that happens to hold the layout's first group.
 */
export function ownerPlacementVisibility(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand
): LayoutClientVisibility | undefined {
  if (
    !OPENS.has(command.type) ||
    !('workspace' in command) ||
    ('groupId' in command && command.groupId) ||
    ('split' in command && command.split) ||
    ('afterTabId' in command && command.afterTabId)
  ) {
    return undefined
  }
  const ws = deps.resolveWorkspace(command.workspace)
  return deps.ownership.groups.isSplitWorkspace(ws)
    ? senderVisibility(deps, command, deps.ownership.ownerOf(ws), undefined)
    : undefined
}

/** `layout.apply` for a window or client: the command runs in its share (S6/S7 route in the apply). */
export function applyClientLayoutCommand(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined
): Promise<LayoutApplyReply> {
  const visibility = senderVisibility(deps, command, windowKey, base)
  return deps.apply(command, visibility ? { visibility } : undefined)
}

/** Main's side of split workspaces for the runtime, over its own layout stream and apply. */
export class RuntimeSplitWorkspaces {
  constructor(private readonly deps: SplitWorkspaceLayoutDeps) {}

  layoutPort(): ReturnType<typeof splitWorkspaceLayoutPort> {
    return splitWorkspaceLayoutPort(this.deps)
  }

  /** `layout.apply` from a window or client: its share of a split workspace (§4, §5). */
  applyClient(
    command: WindowLayoutCommand,
    windowKey: string | undefined,
    base: LayoutClientVisibility | undefined
  ): Promise<LayoutApplyReply> {
    return applyClientLayoutCommand(this.deps, command, windowKey, base)
  }

  /** S6/S7 for every sender; the ownership commit's own apply (`onApplied`) is already routed. */
  route(
    command: WindowLayoutCommand,
    run: Pick<LayoutCommandRunOptions, 'visibility' | 'onApplied'> | undefined
  ): Promise<LayoutApplyReply> | null {
    return run?.onApplied || command.type === 'renameTabs'
      ? null
      : this.deps.ownership.groups.routeLayoutCommand(command, run?.visibility)
  }

  /** A windowless sender's open with no group lands in the owner's groups of a split workspace. */
  withOwnerPlacement<R extends { visibility?: LayoutClientVisibility }>(
    command: WindowLayoutCommand,
    run: R | undefined
  ): R | { visibility?: LayoutClientVisibility } {
    const visibility = run?.visibility ?? ownerPlacementVisibility(this.deps, command)
    return { ...run, ...(visibility ? { visibility } : {}) }
  }
}
