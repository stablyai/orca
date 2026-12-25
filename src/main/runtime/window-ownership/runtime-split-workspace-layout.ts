// Main's side of a split workspace for the runtime: its layout reads, in-write applies, and a sender's share.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  UntitledTab
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import type { RemoteSplitWorkspaceLayouts } from '../workspace-layout/remote-server-layout-client'
import { startSpan } from '../../observability/tracer'
import {
  currentWindowWriteAttribution,
  runWithWindowWriteAttribution,
  windowWriteTraceAttributes,
  type WindowWriteAttribution
} from '../../observability/window-write-attribution'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import {
  applyRunOf,
  applySplitWorkspaceCommit,
  canApplyWithWorkspaceHost
} from './runtime-pure-client-layout-command'
import { buildWorkspaceTabOverview } from './window-hidden-tabs-overview'
import type { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipLayoutPort } from './window-ownership-ports'

export type SplitWorkspaceLayoutDeps = {
  readonly ownership: WindowOwnershipService
  readonly sessionHostOf: (workspaceKey: string) => WorkspaceSessionPartitionId | null
  readonly readPartition: (hostId: WorkspaceSessionPartitionId) => LoadedWorkspaceLayoutRead | null
  readonly remoteLayouts?: () => RemoteSplitWorkspaceLayouts | null
  readonly resolveWorkspace: (key: string, hostHint?: ExecutionHostId) => WorkspaceIdentity
  readonly apply: (
    command: WindowLayoutCommand,
    run?: Pick<RuntimeLayoutApplyRun, 'visibility' | 'onApplied' | 'durable' | 'workspaceHostId'>
  ) => Promise<LayoutApplyReply>
}

/** The layout port's reads and in-write applies, over main's own layout stream. */
export function splitWorkspaceLayoutPort(
  deps: SplitWorkspaceLayoutDeps
): Omit<
  WindowOwnershipLayoutPort,
  'publishOwnerChange' | 'isOutdatedHost' | 'reportedEditorFiles'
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
  const viewOf = (ws: WorkspaceIdentity) =>
    pureRemoteOf(ws) ? undefined : partitionOf(ws)?.desktopView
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
    activeGroupOfOwner: (ws) =>
      viewOf(ws)?.activeGroupIdByWorktree?.[getWorktreeIdFromHostIdentity(ws)],
    activeTabOfGroup: (ws, groupId) =>
      viewOf(ws)?.groups[getWorktreeIdFromHostIdentity(ws)]?.[groupId]?.activeTabId,
    activePaneOfTab: (ws, entityId) => viewOf(ws)?.panes[entityId]?.activeLeafId,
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
    applyInCommit: (ws, command, commit, visibility) =>
      applySplitWorkspaceCommit(pureRemoteOf(ws), ws, command, commit, visibility, deps.apply)
  }
}

/**
 * A window that draws part of a split workspace sends commands in its share. Phones and the CLI,
 * which have no window, see the whole workspace and may name any group (their moves are still
 * routed across owners). Other workspaces keep `base` (git-graph hiding).
 */
export function senderVisibility(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined,
  workspaceHostId?: ExecutionHostId
): LayoutClientVisibility | undefined {
  if (!('workspace' in command) || windowKey === undefined) {
    return base
  }
  const ws = deps.resolveWorkspace(command.workspace, workspaceHostId)
  if (!deps.ownership.groups.isSplitWorkspace(ws)) {
    return base
  }
  const share = deps.ownership.shareOf(windowKey, ws)
  if (share.kind === 'all') {
    return base
  }
  const layout = splitWorkspaceLayoutPort(deps).readWorkspace?.(ws)
  const shown = layout
    ? layoutGroupsVisibility(layout, share.kind === 'groups' ? share.groupIds : new Set())
    : { tab: () => false, group: () => false }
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
 * An open that names no group, from a sender with no window (CLI, agents, phones), lands in the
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

function windowOwnsWorkspaceOrShare(
  deps: SplitWorkspaceLayoutDeps,
  windowKey: string,
  workspaceKey: string,
  workspaceHostId?: ExecutionHostId
): boolean {
  const ws = deps.resolveWorkspace(workspaceKey, workspaceHostId)
  const { ownership } = deps
  return ownership.ownerOf(ws) === windowKey || ownership.shareOf(windowKey, ws).kind !== 'none'
}

function writerAttributionForWindow(windowKey?: string): WindowWriteAttribution | undefined {
  if (windowKey === undefined) {
    return undefined
  }
  const active = currentWindowWriteAttribution()
  return active?.windowKey === windowKey ? active : { windowKey }
}

function traceRejectedLayoutWrite(
  commandType: WindowLayoutCommand['type'],
  attribution: WindowWriteAttribution | undefined
): void {
  const span = startSpan('persistence.terminal-topology', {
    attributes: {
      kind: 'persistence',
      'topology.kind': 'apply_layout',
      'topology.outcome': 'refused',
      'topology.refusal': 'window_not_owned',
      'layout.command': commandType,
      ...windowWriteTraceAttributes(attribution)
    }
  })
  span.end()
}

/** `layout.apply` for a window or client: reject non-owners, and run owned commands in the sender's share (moves across owners route in the apply). */
export async function applyClientLayoutCommand(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined,
  durable = false,
  workspaceHostId?: ExecutionHostId
): Promise<LayoutApplyReply> {
  if (workspaceHostId !== undefined && !canApplyWithWorkspaceHost(command, windowKey)) {
    return { ok: false, code: 'host_not_owned' }
  }
  const attribution = writerAttributionForWindow(windowKey)
  let gatedCommand: WindowLayoutCommand = command
  let refusedRenames: UntitledTab[] | undefined

  if (windowKey !== undefined) {
    if (command.type === 'renameTabs') {
      const owned: typeof command.renames = []
      const refused: UntitledTab[] = []
      for (const rename of command.renames) {
        if (windowOwnsWorkspaceOrShare(deps, windowKey, rename.workspace)) {
          owned.push(rename)
        } else {
          refused.push({
            workspace: rename.workspace,
            tabId: rename.tabId,
            code: 'window_not_owned'
          })
        }
      }
      if (refused.length > 0) {
        traceRejectedLayoutWrite(command.type, attribution)
        gatedCommand = { ...command, renames: owned }
        refusedRenames = refused
      }
      if (owned.length === 0) {
        return { ok: true, result: refused.length > 0 ? { untitled: refused } : {} }
      }
    } else if (command.type === 'moveTabToWorkspace') {
      if (
        !windowOwnsWorkspaceOrShare(deps, windowKey, command.workspace) ||
        !windowOwnsWorkspaceOrShare(deps, windowKey, command.toWorkspace)
      ) {
        traceRejectedLayoutWrite(command.type, attribution)
        return { ok: false, code: 'window_not_owned' }
      }
    } else if (command.type === 'renameEditorFiles') {
      if (!windowOwnsWorkspaceOrShare(deps, windowKey, command.workspace)) {
        traceRejectedLayoutWrite(command.type, attribution)
        return { ok: false, code: 'window_not_owned' }
      }
      if (command.alsoIn) {
        const ownedAlsoIn = command.alsoIn.filter((entry) =>
          windowOwnsWorkspaceOrShare(deps, windowKey, entry.workspace)
        )
        if (ownedAlsoIn.length !== command.alsoIn.length) {
          traceRejectedLayoutWrite(command.type, attribution)
          gatedCommand =
            ownedAlsoIn.length > 0
              ? { ...command, alsoIn: ownedAlsoIn }
              : {
                  type: 'renameEditorFiles',
                  workspace: command.workspace,
                  renames: command.renames
                }
        }
      }
    } else if (!windowOwnsWorkspaceOrShare(deps, windowKey, command.workspace, workspaceHostId)) {
      traceRejectedLayoutWrite(command.type, attribution)
      return { ok: false, code: 'window_not_owned' }
    }
  }

  const visibility = senderVisibility(deps, gatedCommand, windowKey, base, workspaceHostId)
  const reply = await runWithWindowWriteAttribution(attribution, () =>
    deps.apply(gatedCommand, applyRunOf(visibility, durable, workspaceHostId))
  )
  return refusedRenames && reply.ok
    ? {
        ...reply,
        result: {
          ...reply.result,
          untitled: [...(reply.result.untitled ?? []), ...refusedRenames]
        }
      }
    : reply
}

/** Main's side of split workspaces for the runtime, over its own layout stream and apply. */
export class RuntimeSplitWorkspaces {
  constructor(private readonly deps: SplitWorkspaceLayoutDeps) {}

  layoutPort(): ReturnType<typeof splitWorkspaceLayoutPort> {
    return splitWorkspaceLayoutPort(this.deps)
  }

  /** `layout.apply` from a window or client: its share of a split workspace. */
  applyClient(
    command: WindowLayoutCommand,
    windowKey: string | undefined,
    base: LayoutClientVisibility | undefined,
    durable = false,
    workspaceHostId?: ExecutionHostId
  ): Promise<LayoutApplyReply> {
    return applyClientLayoutCommand(this.deps, command, windowKey, base, durable, workspaceHostId)
  }

  /** Routes commands across owners for every sender; the ownership commit's own apply (`onApplied`) is already routed. */
  route(
    command: WindowLayoutCommand,
    run: Pick<RuntimeLayoutApplyRun, 'visibility' | 'onApplied' | 'workspaceHostId'> | undefined
  ): Promise<LayoutApplyReply> | null {
    const { groups } = this.deps.ownership
    return run?.onApplied || command.type === 'renameTabs'
      ? null
      : groups.routeLayoutCommand(command, run?.visibility, run?.workspaceHostId)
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
