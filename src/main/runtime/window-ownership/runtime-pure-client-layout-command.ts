import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { clientLayoutCommand } from '../../../shared/workspace-layout/client-views/workspace-layout-client-command'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import type {
  RemoteServerLayoutManager,
  RemoteSplitWorkspaceLayouts
} from '../workspace-layout/remote-server-layout-client'
import type { GroupLayoutCommand } from './window-group-commit'

function isPureClientSplitLayoutCommand(
  command: WindowLayoutCommand
): command is Extract<
  WindowLayoutCommand,
  { type: 'splitGroup' | 'createEmptyGroup' | 'moveTab' | 'moveTabs' }
> {
  return (
    command.type === 'splitGroup' ||
    command.type === 'createEmptyGroup' ||
    command.type === 'moveTab' ||
    command.type === 'moveTabs'
  )
}

export function canApplyWithWorkspaceHost(
  command: WindowLayoutCommand,
  windowKey: string | undefined
): boolean {
  return windowKey !== undefined && isPureClientSplitLayoutCommand(command)
}

export function applyRunOf(
  visibility: LayoutClientVisibility | undefined,
  durable: boolean,
  workspaceHostId: ExecutionHostId | undefined
): Pick<RuntimeLayoutApplyRun, 'visibility' | 'durable' | 'workspaceHostId'> | undefined {
  if (!visibility && !durable && !workspaceHostId) {
    return undefined
  }
  return {
    ...(visibility ? { visibility } : {}),
    ...(durable ? { durable: true } : {}),
    ...(workspaceHostId ? { workspaceHostId } : {})
  }
}

function guardPureClientHostCommand(
  remoteServerLayouts: Pick<RemoteServerLayoutManager, 'isPureClientHost'>,
  command: WindowLayoutCommand,
  hostId: ExecutionHostId | undefined
): Promise<LayoutApplyReply> | null {
  if (hostId === undefined) {
    return null
  }
  return !isPureClientSplitLayoutCommand(command) || !remoteServerLayouts.isPureClientHost(hostId)
    ? Promise.resolve({ ok: false, code: 'host_not_owned' })
    : null
}

type VisibleCommandCheck =
  | { readonly ok: true; readonly command: GroupLayoutCommand }
  | { readonly ok: false; readonly code: 'workspace_not_found' | 'group_not_found' }

function visibleGroupLayoutCommand(
  readWorkspace: (ws: WorkspaceIdentity) => WorkspaceLayout | undefined,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand,
  visibility: LayoutClientVisibility | undefined
): VisibleCommandCheck {
  if (!visibility) {
    return { ok: true, command }
  }
  const layout = readWorkspace(ws)
  if (!layout) {
    return { ok: false, code: 'workspace_not_found' }
  }
  const checked = clientLayoutCommand(
    {
      hostId: getExecutionHostIdFromWorktreeHostIdentity(ws) ?? LOCAL_EXECUTION_HOST_ID,
      workspaces: { [command.workspace]: layout },
      records: {},
      legacy: { terminalRowOwners: {} }
    },
    command,
    visibility
  )
  if (checked.type === 'refused') {
    return { ok: false, code: checked.code }
  }
  if (
    (command.type === 'moveTab' && checked.type === 'moveTab') ||
    (command.type === 'moveTabs' && checked.type === 'moveTabs') ||
    (command.type === 'setGroupRatios' && checked.type === 'setGroupRatios')
  ) {
    return { ok: true, command: checked }
  }
  return { ok: true, command }
}

export function applySplitWorkspaceCommit(
  remote: RemoteSplitWorkspaceLayouts | null,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand,
  commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean,
  visibility: LayoutClientVisibility | undefined,
  applyLocal: (
    command: GroupLayoutCommand,
    run?: Pick<RuntimeLayoutApplyRun, 'visibility' | 'onApplied' | 'durable'>
  ) => Promise<LayoutApplyReply>
): Promise<LayoutApplyReply> {
  if (remote) {
    const checked = visibleGroupLayoutCommand(
      (id) => remote.readWorkspace(id),
      ws,
      command,
      visibility
    )
    return checked.ok
      ? remote.applyInCommit(ws, checked.command, commit)
      : Promise.resolve({ ok: false, code: checked.code })
  }
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
  if (hostId && parseExecutionHostId(hostId)?.kind === 'runtime') {
    return Promise.resolve({ ok: false, code: 'host_not_owned' })
  }
  return applyLocal(command, { onApplied: commit, ...(visibility ? { visibility } : {}) })
}

// Only the group and tab-move commands below route via desktop main for split pure-client workspaces; other desktop-main
// callers (titles, launch tabs, restored placement) stay untouched here until PR 4 freezes runtime:* partitions.
function applyPureClientRemoteLayoutCommand(
  remoteServerLayouts: Pick<
    RemoteServerLayoutManager,
    'applyDirect' | 'isPureClientHost' | 'readWorkspace'
  >,
  resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity,
  command: WindowLayoutCommand,
  run?: Pick<RuntimeLayoutApplyRun, 'workspaceHostId' | 'visibility'>
): Promise<LayoutApplyReply> | null {
  const explicitHostId = run?.workspaceHostId
  if (!isPureClientSplitLayoutCommand(command)) {
    return explicitHostId !== undefined
      ? Promise.resolve({ ok: false, code: 'host_not_owned' })
      : null
  }
  const ws = resolveWorkspace(command.workspace)
  let checkedCommand: GroupLayoutCommand = command
  if (run?.visibility) {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
    if (!hostId || !remoteServerLayouts.isPureClientHost(hostId)) {
      return explicitHostId !== undefined
        ? Promise.resolve({ ok: false, code: 'host_not_owned' })
        : null
    }
    const checked = visibleGroupLayoutCommand(
      (id) => remoteServerLayouts.readWorkspace(id),
      ws,
      command,
      run.visibility
    )
    if (!checked.ok) {
      return Promise.resolve({ ok: false, code: checked.code })
    }
    checkedCommand = checked.command
  }
  return (
    remoteServerLayouts.applyDirect(ws, checkedCommand) ??
    (explicitHostId !== undefined ? Promise.resolve({ ok: false, code: 'host_not_owned' }) : null)
  )
}

type SplitOrPureClientLayoutHost = {
  readonly remoteServerLayouts: Pick<
    RemoteServerLayoutManager,
    'applyDirect' | 'isPureClientHost' | 'readWorkspace'
  >
  readonly splitWorkspaces: {
    route(
      command: WindowLayoutCommand,
      run: Pick<RuntimeLayoutApplyRun, 'visibility' | 'onApplied' | 'workspaceHostId'> | undefined
    ): Promise<LayoutApplyReply> | null
  }
  resolveWorkspaceIdentity(worktreeId: string, hostHint?: ExecutionHostId): WorkspaceIdentity
}

export function applySplitOrPureClientLayoutCommand(
  host: SplitOrPureClientLayoutHost,
  command: WindowLayoutCommand,
  run?: RuntimeLayoutApplyRun
): Promise<LayoutApplyReply> | null {
  return (
    guardPureClientHostCommand(host.remoteServerLayouts, command, run?.workspaceHostId) ??
    host.splitWorkspaces.route(command, run) ??
    applyPureClientRemoteLayoutCommand(
      host.remoteServerLayouts,
      (key) => host.resolveWorkspaceIdentity(key, run?.workspaceHostId),
      command,
      run
    )
  )
}
