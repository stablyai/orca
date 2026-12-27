import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { clientLayoutCommand } from '../../../shared/workspace-layout/client-views/workspace-layout-client-command'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RemoteServerLayoutManager } from '../workspace-layout/remote-server-layout-client'

type ServerSplitCommand = Extract<
  WindowLayoutCommand,
  { type: 'splitGroup' | 'createEmptyGroup' | 'moveTab' | 'moveTabs' }
>

function isServerSplitCommand(command: WindowLayoutCommand): command is ServerSplitCommand {
  return (
    command.type === 'splitGroup' ||
    command.type === 'createEmptyGroup' ||
    command.type === 'moveTab' ||
    command.type === 'moveTabs'
  )
}

/** Windows name a paired server's workspace with its host; a bare key may be a local one. */
function namesServerWorkspace(workspaceKey: string): boolean {
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
  return hostId !== undefined && parseExecutionHostId(hostId)?.kind === 'runtime'
}

/** Servers don't know desktop windows' shares, so main refuses what the sender may not change. */
export function serverSplitCommandRefusal(
  command: WindowLayoutCommand,
  windowKey: string | undefined,
  visibility: LayoutClientVisibility | undefined,
  readServerWorkspace: (workspaceKey: string) => WorkspaceLayout | undefined
): Extract<LayoutApplyReply, { ok: false }>['code'] | null {
  if (!('workspace' in command) || !namesServerWorkspace(command.workspace)) {
    return null
  }
  if (windowKey === undefined || !isServerSplitCommand(command)) {
    return 'host_not_owned'
  }
  const layout = readServerWorkspace(command.workspace)
  if (!layout) {
    return 'workspace_not_found'
  }
  const seen = clientLayoutCommand(
    { workspaces: { [command.workspace]: layout } },
    command,
    visibility
  )
  return seen.type === 'refused' ? seen.code : null
}

// Only the group and tab-move commands above route via desktop main for split pure-client workspaces; other desktop-main
// callers (titles, launch tabs, restored placement) stay untouched here until PR 4 freezes runtime:* partitions.
export function applyPureClientRemoteLayoutCommand(
  remoteServerLayouts: Pick<RemoteServerLayoutManager, 'applyDirect'>,
  resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity,
  command: WindowLayoutCommand
): Promise<LayoutApplyReply> | null {
  if (!isServerSplitCommand(command)) {
    return null
  }
  const applied = remoteServerLayouts.applyDirect(resolveWorkspace(command.workspace), command)
  // A server that stopped taking layouts meanwhile: its command must not fall through to local ones.
  return applied || !namesServerWorkspace(command.workspace)
    ? applied
    : Promise.resolve({ ok: false, code: 'host_not_owned' })
}
