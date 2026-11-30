import type { WorktreeBotChat } from '../../../../shared/bots/worktree-bot-chat'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export async function assertWorktreeBotChatHome(
  args: {
    store: RuntimeStore
    ports: { readStoreInstallationId?: () => Promise<string | undefined> }
  },
  target: HostWorktreeTarget,
  worktree: { instanceId?: string },
  assignment: WorktreeBotChat
): Promise<void> {
  const { store } = args
  const { instanceId } = worktree
  const installationId = await args.ports.readStoreInstallationId?.()
  const key = worktreeWorkspaceKey(target.id)
  const cross = store.getCrossStoreWorkspaceLineage?.(key)
  const local = store.getWorkspaceLineage?.(key)
  const parent = cross?.parent
  const homeInstanceId = assignment.homeWorkspaceId.slice('folder:'.length)
  const matches = cross
    ? cross.childInstanceId === instanceId &&
      parent?.workspaceKey === assignment.homeWorkspaceId &&
      parent.instanceId === homeInstanceId &&
      parent.installationId === assignment.homeInstallationId
    : !!local &&
      local.childInstanceId === instanceId &&
      local.parentWorkspaceKey === assignment.homeWorkspaceId &&
      local.parentInstanceId === homeInstanceId &&
      installationId === assignment.homeInstallationId
  const owner = store.getAllWorktreeMeta()[target.id]
  const meta = store.getWorktreeMetaForHost?.(target.id, target.hostId)
  if (
    !instanceId ||
    !matches ||
    owner?.hostId !== target.hostId ||
    meta?.instanceId !== instanceId
  ) {
    throw new Error('The workspace is no longer attached to this bot home on this host.')
  }
}
