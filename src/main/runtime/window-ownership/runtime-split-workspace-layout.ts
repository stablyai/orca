// Main's side of a split workspace for the runtime: its layout reads, in-write applies, and a sender's share.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  UntitledTab
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import { startSpan } from '../../observability/tracer'
import {
  currentWindowWriteAttribution,
  runWithWindowWriteAttribution,
  windowWriteTraceAttributes,
  type WindowWriteAttribution
} from '../../observability/window-write-attribution'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import { isPureClientSplitLayoutCommand } from './runtime-pure-client-layout-command'
import {
  splitWorkspaceLayoutPort,
  type SplitWorkspaceLayoutDeps,
  type SplitWorkspaceLayoutRun
} from './runtime-split-workspace-layout-port'

export { splitWorkspaceLayoutPort, type SplitWorkspaceLayoutDeps, type SplitWorkspaceLayoutRun }

/**
 * §4: a window that draws part of a split workspace sends commands in its share. Phones and the CLI,
 * which have no window, see the whole workspace and may name any group (S6/S7 still route their moves).
 * Other workspaces keep `base` (git-graph hiding).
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
  command: WindowLayoutCommand,
  workspaceHostId?: ExecutionHostId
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
  const ws = deps.resolveWorkspace(command.workspace, workspaceHostId)
  return deps.ownership.groups.isSplitWorkspace(ws)
    ? senderVisibility(deps, command, deps.ownership.ownerOf(ws), undefined, workspaceHostId)
    : undefined
}

function windowOwnsWorkspaceOrShare(
  deps: SplitWorkspaceLayoutDeps,
  windowKey: string,
  workspaceKey: string,
  workspaceHostId?: ExecutionHostId
): boolean {
  const ws = deps.resolveWorkspace(workspaceKey, workspaceHostId)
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
  if (active?.windowKey === windowKey) {
    return active
  }
  return { windowKey }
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

/** `layout.apply` for a window or client: reject non-owners, and run owned commands in the sender's share (S6/S7 route in the apply). */
export async function applyClientLayoutCommand(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  base: LayoutClientVisibility | undefined,
  durable = false,
  workspaceHostId?: ExecutionHostId
): Promise<LayoutApplyReply> {
  if (workspaceHostId !== undefined && !isPureClientSplitLayoutCommand(command)) {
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
      }
      if (owned.length === 0) {
        return { ok: true, result: refused.length > 0 ? { untitled: refused } : {} }
      }
      if (refused.length > 0) {
        gatedCommand = { ...command, renames: owned }
        refusedRenames = refused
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
  const run: SplitWorkspaceLayoutRun = {
    ...(visibility ? { visibility } : {}),
    ...(durable ? { durable: true } : {}),
    ...(workspaceHostId ? { workspaceHostId } : {})
  }
  const reply = await runWithWindowWriteAttribution(attribution, () =>
    deps.apply(gatedCommand, visibility || durable || workspaceHostId ? run : undefined)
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

  /** `layout.apply` from a window or client: its share of a split workspace (§4, §5). */
  applyClient(
    command: WindowLayoutCommand,
    windowKey: string | undefined,
    base: LayoutClientVisibility | undefined,
    durable = false,
    workspaceHostId?: ExecutionHostId
  ): Promise<LayoutApplyReply> {
    return applyClientLayoutCommand(this.deps, command, windowKey, base, durable, workspaceHostId)
  }

  /** S6/S7 for every sender; the ownership commit's own apply (`onApplied`) is already routed. */
  route(
    command: WindowLayoutCommand,
    run: Pick<SplitWorkspaceLayoutRun, 'visibility' | 'onApplied' | 'workspaceHostId'> | undefined
  ): Promise<LayoutApplyReply> | null {
    return run?.onApplied || command.type === 'renameTabs'
      ? null
      : this.deps.ownership.groups.routeLayoutCommand(
          command,
          run?.visibility,
          run?.workspaceHostId
        )
  }

  /** A windowless sender's open with no group lands in the owner's groups of a split workspace. */
  withOwnerPlacement<R extends Pick<SplitWorkspaceLayoutRun, 'visibility' | 'workspaceHostId'>>(
    command: WindowLayoutCommand,
    run: R | undefined
  ): R | { visibility?: LayoutClientVisibility } {
    const visibility =
      run?.visibility ?? ownerPlacementVisibility(this.deps, command, run?.workspaceHostId)
    return { ...run, ...(visibility ? { visibility } : {}) }
  }
}
