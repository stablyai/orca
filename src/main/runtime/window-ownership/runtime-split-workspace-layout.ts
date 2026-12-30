// Main's side of a split workspace for the runtime: its layout reads, in-write applies, and a sender's share.

import { remoteLayoutVisibility } from './window-group-remote-projection'
import {
  isExecutionHostPartition,
  type WorkspaceSessionPartitionId
} from '#shared/workspace-session/teammate-homes-session-partition'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  UntitledTab
} from '#shared/workspace-layout/workspace-layout-command-types'
import type { LoadedWorkspaceLayoutRead } from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { RemoteSplitWorkspaceLayouts } from '../workspace-layout/remote-server-layout-client'
import { startSpan } from '../../observability/tracer'
import {
  currentWindowWriteAttribution,
  runWithWindowWriteAttribution,
  windowWriteTraceAttributes,
  type WindowWriteAttribution
} from '../../observability/window-write-attribution'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import { serverSplitCommandRefusal } from './runtime-pure-client-layout-command'
import {
  buildWorkspaceTabOverview,
  type WorkspaceTabOverviewEntry,
  type WorkspaceTabOverviewOptions
} from './window-hidden-tabs-overview'
import type { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipLayoutPort } from './window-ownership-ports'

export type SplitWorkspaceLayoutDeps = {
  readonly ownership: WindowOwnershipService
  readonly sessionHostOf: (workspaceKey: string) => WorkspaceSessionPartitionId | null
  readonly readPartition: (hostId: WorkspaceSessionPartitionId) => LoadedWorkspaceLayoutRead | null
  readonly remoteLayouts?: () => RemoteSplitWorkspaceLayouts | null
  readonly resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity
  readonly apply: (
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'visibility' | 'onApplied' | 'durable'>
  ) => Promise<LayoutApplyReply>
}

/**
 * The tabs of a workspace whose id is drawn from another host's saved tabs. This host's unsaved text
 * is in its own partition or among the drawn tabs. A drawn file saved without a host may belong to
 * either host, so it counts for this one too, and is unsaved when either host's window says so.
 */
function sharedIdTabOverview(
  deps: SplitWorkspaceLayoutDeps,
  ws: WorkspaceIdentity,
  options: WorkspaceTabOverviewOptions
): WorkspaceTabOverviewEntry[] | null {
  const key = getWorktreeIdFromHostIdentity(ws)
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
  const drawnHostId = deps.sessionHostOf(key)
  if (!hostId || !drawnHostId || drawnHostId === hostId || !isExecutionHostPartition(drawnHostId)) {
    return null
  }
  const drawnPartition = deps.readPartition(drawnHostId)
  const drawnWs = workspaceIdentityOf(drawnHostId, key)
  const seenByDrawnOwner = buildWorkspaceTabOverview(ws, drawnPartition, {
    reportedEditorFilesForGroup: (groupId) =>
      options.reportedEditorFilesForGroup?.(groupId, drawnWs)
  })
  const drawn = buildWorkspaceTabOverview(ws, drawnPartition, options)
    .map((tab, index) => (seenByDrawnOwner[index]?.isDirty ? { ...tab, isDirty: true } : tab))
    .filter((tab) => !tab.fileHostId || tab.fileHostId === hostId)
  const own = deps.readPartition(hostId)
  if (!own?.layout.workspaces[key]) {
    return drawn
  }
  return [
    // No window draws these, so no window reports them: their saved drafts decide.
    ...buildWorkspaceTabOverview(ws, own),
    ...drawn
  ]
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
      (opts?.isNamed ? sharedIdTabOverview(deps, ws, opts) : null) ??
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

/**
 * Windows send commands in their share. The local CLI sees the whole workspace.
 * A CLI using --environment keeps the paired desktop's view in `base`.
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
  workspaceKey: string
): boolean {
  const ws = deps.resolveWorkspace(workspaceKey)
  return (
    deps.ownership.ownerOf(ws) === windowKey ||
    deps.ownership.shareOf(windowKey, ws).kind !== 'none'
  )
}

function writerAttributionForWindow(
  windowKey: string | undefined
): WindowWriteAttribution | undefined {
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
  durable = false
): Promise<LayoutApplyReply> {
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
      }
      if (owned.length === 0) {
        return { ok: true, result: refused.length > 0 ? { untitled: refused } : {} }
      }
      if (refused.length > 0) {
        gatedCommand = { ...command, renames: owned }
        refusedRenames = refused
      }
    } else if (command.type === 'moveTabToWorkspace') {
      // A person may hand a tab to a workspace another window shows.
      if (!windowOwnsWorkspaceOrShare(deps, windowKey, command.workspace)) {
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
    } else if (!windowOwnsWorkspaceOrShare(deps, windowKey, command.workspace)) {
      traceRejectedLayoutWrite(command.type, attribution)
      return { ok: false, code: 'window_not_owned' }
    }
  }

  const visibility = senderVisibility(deps, gatedCommand, windowKey, base)
  const refusal = serverSplitCommandRefusal(gatedCommand, windowKey, visibility, (key) =>
    deps.remoteLayouts?.()?.readWorkspace(deps.resolveWorkspace(key))
  )
  if (refusal) {
    return { ok: false, code: refusal }
  }
  const run = { ...(visibility ? { visibility } : {}), ...(durable ? { durable: true } : {}) }
  const reply = await runWithWindowWriteAttribution(attribution, () =>
    deps.apply(gatedCommand, visibility || durable ? run : undefined)
  )
  if (refusedRenames && reply.ok) {
    return {
      ...reply,
      result: {
        ...reply.result,
        untitled: [...(reply.result.untitled ?? []), ...refusedRenames]
      }
    }
  }
  return reply
}

/** Main's side of split workspaces for the runtime, over its own layout stream and apply. */
export class RuntimeSplitWorkspaces {
  constructor(private readonly deps: SplitWorkspaceLayoutDeps) {}

  layoutPort(): ReturnType<typeof splitWorkspaceLayoutPort> {
    return splitWorkspaceLayoutPort(this.deps)
  }

  /** `layout.apply` from a window or client: its share of a split workspace. */
  async applyClient(
    command: WindowLayoutCommand,
    windowKey: string | undefined,
    base: LayoutClientVisibility | undefined,
    durable = false,
    remote = false
  ): Promise<LayoutApplyReply> {
    if (remote) {
      await this.deps.ownership.claimsReady
      base = remoteLayoutVisibility(this.deps, command, base)
      const refusal = command.type !== 'renameTabs' && base.validate?.(command)
      if (refusal) {
        return { ok: false, code: refusal }
      }
    }
    return applyClientLayoutCommand(this.deps, command, windowKey, base, durable)
  }

  /** Routes commands across owners for every sender; the ownership commit's own apply (`onApplied`) is already routed. */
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
