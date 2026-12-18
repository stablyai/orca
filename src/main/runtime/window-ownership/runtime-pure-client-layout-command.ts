import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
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

// Only S4 window group commands route via desktop main for split pure-client workspaces; other desktop-main
// callers (titles, launch tabs, restored placement) stay untouched here until PR 4 freezes runtime:* partitions.
export function applyPureClientRemoteLayoutCommand(
  remoteServerLayouts: Pick<RemoteServerLayoutManager, 'applyDirect'>,
  resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity,
  command: WindowLayoutCommand,
  explicitHostId?: ExecutionHostId
): Promise<LayoutApplyReply> | null {
  const isExplicitRuntime = parseExecutionHostId(explicitHostId)?.kind === 'runtime'
  if (!isPureClientSplitLayoutCommand(command)) {
    return isExplicitRuntime ? Promise.resolve({ ok: false, code: 'host_not_owned' }) : null
  }
  const direct = remoteServerLayouts.applyDirect(resolveWorkspace(command.workspace), command)
  if (direct) {
    return direct
  }
  return isExplicitRuntime ? Promise.resolve({ ok: false, code: 'host_not_owned' }) : null
}
