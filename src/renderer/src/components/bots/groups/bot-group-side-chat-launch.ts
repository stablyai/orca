import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

type BotGroupSideChatLaunch = {
  worktreeId: string
  surface: { worktreeId: string; tabId: string }
}

/** A room-side fork opens beside its source only when the local layout owns both workspaces. */
export function botGroupSideChatLaunch(
  targetKind: RuntimeClientTarget['kind'],
  botWorkspaceId: string | undefined,
  roomWorkspaceId: string | undefined,
  tabId: string
): BotGroupSideChatLaunch | null {
  if (targetKind !== 'local' || !botWorkspaceId || !roomWorkspaceId) {
    return null
  }
  return {
    worktreeId: botWorkspaceId,
    surface: { worktreeId: roomWorkspaceId, tabId }
  }
}
