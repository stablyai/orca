import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RemoteServerLayoutManager } from '../workspace-layout/remote-server-layout-client'

// Only the group and tab-move commands below route via desktop main for split pure-client workspaces; other desktop-main
// callers (titles, launch tabs, restored placement) stay untouched here until PR 4 freezes runtime:* partitions.
export function applyPureClientRemoteLayoutCommand(
  remoteServerLayouts: Pick<RemoteServerLayoutManager, 'applyDirect'>,
  resolveWorkspace: (workspaceKey: string) => WorkspaceIdentity,
  command: WindowLayoutCommand
): Promise<LayoutApplyReply> | null {
  if (
    command.type !== 'splitGroup' &&
    command.type !== 'createEmptyGroup' &&
    command.type !== 'moveTab' &&
    command.type !== 'moveTabs'
  ) {
    return null
  }
  return remoteServerLayouts.applyDirect(resolveWorkspace(command.workspace), command)
}
