import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import type { RemoteServerLayoutManager } from '../workspace-layout/remote-server-layout-client'

export function isPureClientSplitLayoutCommand(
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

export function guardPureClientHostCommand(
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

// Only S4 window group commands route via desktop main for split pure-client workspaces; other desktop-main
// callers (titles, launch tabs, restored placement) stay untouched here until PR 4 freezes runtime:* partitions.
export function applyPureClientRemoteLayoutCommand(
  remoteServerLayouts: Pick<RemoteServerLayoutManager, 'applyDirect'>,
  resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity,
  command: WindowLayoutCommand,
  explicitHostId?: ExecutionHostId
): Promise<LayoutApplyReply> | null {
  if (!isPureClientSplitLayoutCommand(command)) {
    return explicitHostId !== undefined
      ? Promise.resolve({ ok: false, code: 'host_not_owned' })
      : null
  }
  return (
    remoteServerLayouts.applyDirect(resolveWorkspace(command.workspace), command) ??
    (explicitHostId !== undefined ? Promise.resolve({ ok: false, code: 'host_not_owned' }) : null)
  )
}
